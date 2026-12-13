/**
 * Size-optimized macOS `.app` desktop bundle builder.
 *
 * Replaces the ~97 MB embedded Bun runtime + 15 MB full Craft binary with:
 *   - ~35 KB signed native arm64 Mach-O launcher (resolves Pantry / system Bun)
 *   - 2.1 MB `craft-webview` runtime (dedicated WKWebView-only Craft binary)
 *   - ~140 KB minified ESM agent bundle (`Contents/Resources/agent.js`)
 *   - ~1.0 MB deduplicated STX views (`Contents/Resources/views/`)
 *   - ~350 KB optimized Retina `AppIcon.icns`
 *
 * Cuts installed `.app` size from ~113 MB down to ~3.6 MB (~97% smaller)
 * while preserving Developer ID hardened-runtime signing, native macOS
 * menus (`Cmd+,` System Settings), vibrancy, and Ed25519 self-updates.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import {
  codesignArgs,
  findDevelopmentIdentity,
  loadWebviewDesktop,
  plistValue,
  probeCraftFlags,
  renderInfoPlist,
  webviewManifest,
} from '@stacksjs/desktop-build'

const root = process.cwd()
const pkg = existsSync(join(root, 'package.json'))
  ? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: string }
  : {}

const config = await loadWebviewDesktop(root, pkg.version)
if (!config)
  throw new Error('config/desktop.ts has no webview section.')

const identityArgIdx = process.argv.indexOf('--identity')
const identity = (identityArgIdx >= 0 ? process.argv[identityArgIdx + 1] : undefined)
  ?? process.env.DESKTOP_SIGNING_IDENTITY
  ?? findDevelopmentIdentity()
  ?? '-'

const outputDir = resolve(root, config.output, 'darwin-arm64')
const workDir = resolve(root, config.output, '.thin-build')
const viewsOut = join(workDir, 'views')
const appPath = join(outputDir, `${config.appName}.app`)
const contents = join(appPath, 'Contents')
const macosDir = join(contents, 'MacOS')
const resourcesDir = join(contents, 'Resources')

rmSync(workDir, { recursive: true, force: true })
mkdirSync(viewsOut, { recursive: true })
mkdirSync(outputDir, { recursive: true })

function run(cmd: string, args: string[], env?: Record<string, string | undefined>): void {
  execFileSync(cmd, args, {
    cwd: root,
    stdio: 'inherit',
    env: env ? { ...process.env, ...env } : process.env,
  })
}

/** Resolve the dedicated ~2.1 MB `craft-webview` binary (never a shell shim). */
function resolveCraftWebview(): string {
  const candidates = [
    process.env.CRAFT_WEBVIEW_BIN,
    join(process.env.HOME || '', '.local/share/pantry/global/packages/craft-native.org/v0/bin/craft-webview'),
  ].filter((v): v is string => Boolean(v))

  for (const candidate of candidates) {
    if (existsSync(candidate) && readFileSync(candidate).subarray(0, 2).toString() !== '#!')
      return candidate
  }

  // Fallback: resolve `craft-webview` via symlink/shim from Pantry global bin
  const shim = join(process.env.HOME || '', '.local/share/pantry/global/bin/craft-webview')
  if (existsSync(shim)) {
    const text = readFileSync(shim, 'utf8')
    const match = text.match(/exec\s+"\$d\/([^"]+)"/)
    if (match?.[1]) {
      const target = resolve(dirname(shim), match[1])
      if (existsSync(target) && readFileSync(target).subarray(0, 2).toString() !== '#!')
        return target
    }
  }

  throw new Error('Could not find native craft-webview binary (~2.1 MB). Install craft-native.org via Pantry or set CRAFT_WEBVIEW_BIN.')
}

/** Build a compact Apple `.icns` container using ffmpeg-optimized PNG chunks directly. */
function buildOptimizedIcns(sourcePng: string, outIcns: string, scratch: string): void {
  const specs: Array<{ type: string, size: number }> = [
    { type: 'icp4', size: 16 },
    { type: 'icp5', size: 32 },
    { type: 'icp6', size: 64 },
    { type: 'ic07', size: 128 },
    { type: 'ic08', size: 256 },
    { type: 'ic09', size: 512 },
    { type: 'ic10', size: 1024 },
  ]

  const hasFfmpeg = (() => {
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
      return true
    }
    catch {
      return false
    }
  })()

  const chunks: Buffer[] = []
  for (const spec of specs) {
    const rawPng = join(scratch, `raw-${spec.size}.png`)
    const finalPng = join(scratch, `opt-${spec.size}.png`)
    execFileSync('sips', ['-z', String(spec.size), String(spec.size), sourcePng, '--out', rawPng], { stdio: 'ignore' })
    if (hasFfmpeg) {
      try {
        execFileSync('ffmpeg', [
          '-y',
          '-loglevel',
          'error',
          '-i',
          rawPng,
          '-vf',
          'split[s0][s1];[s0]palettegen=max_colors=256:reserve_transparent=1:stats_mode=single[p];[s1][p]paletteuse=dither=sierra2_4a',
          '-compression_level',
          '100',
          finalPng,
        ], { stdio: 'ignore' })
      }
      catch {
        copyFileSync(rawPng, finalPng)
      }
    }
    else {
      copyFileSync(rawPng, finalPng)
    }

    const rawBytes = readFileSync(rawPng)
    const optBytes = readFileSync(finalPng)
    const pngBytes = optBytes.length < rawBytes.length ? optBytes : rawBytes
    const header = Buffer.alloc(8)
    header.write(spec.type, 0, 4, 'ascii')
    header.writeUInt32BE(8 + pngBytes.length, 4)
    chunks.push(header, pngBytes)
  }

  const totalLen = 8 + chunks.reduce((sum, b) => sum + b.length, 0)
  const fileHeader = Buffer.alloc(8)
  fileHeader.write('icns', 0, 4, 'ascii')
  fileHeader.writeUInt32BE(totalLen, 4)
  writeFileSync(outIcns, Buffer.concat([fileHeader, ...chunks]))
}

/** Native ~35 KB arm64 Mach-O launcher that execs Pantry/system Bun with Contents/Resources/agent.js. */
const LAUNCHER_C = String.raw`
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int is_exec(const char *p) {
  return p && p[0] != '\0' && access(p, X_OK) == 0;
}

static int find_bun(char *out, size_t out_len) {
  const char *env_bun = getenv("STACKS_BUN");
  if (!is_exec(env_bun)) env_bun = getenv("BUN_BIN");
  if (is_exec(env_bun)) {
    snprintf(out, out_len, "%s", env_bun);
    return 1;
  }

  const char *home = getenv("HOME");
  if (home && home[0] != '\0') {
    const char *home_candidates[] = {
      "/.local/share/pantry/global/packages/bun.com/v1/bin/bun",
      "/.local/share/pantry/global/bin/bun",
      "/.bun/bin/bun",
      NULL
    };
    for (int i = 0; home_candidates[i]; i++) {
      snprintf(out, out_len, "%s%s", home, home_candidates[i]);
      if (is_exec(out)) return 1;
    }
  }

  const char *sys_candidates[] = {
    "/opt/homebrew/bin/bun",
    "/usr/local/bin/bun",
    NULL
  };
  for (int i = 0; sys_candidates[i]; i++) {
    if (is_exec(sys_candidates[i])) {
      snprintf(out, out_len, "%s", sys_candidates[i]);
      return 1;
    }
  }

  const char *path_env = getenv("PATH");
  if (path_env) {
    char copy[4096];
    snprintf(copy, sizeof(copy), "%s", path_env);
    char *save = NULL;
    for (char *dir = strtok_r(copy, ":", &save); dir; dir = strtok_r(NULL, ":", &save)) {
      snprintf(out, out_len, "%s/bun", dir);
      if (is_exec(out)) return 1;
    }
  }
  return 0;
}

int main(int argc, char **argv) {
  char raw_exe[PATH_MAX];
  uint32_t raw_size = sizeof(raw_exe);
  if (_NSGetExecutablePath(raw_exe, &raw_size) != 0) {
    fprintf(stderr, "Failed to resolve executable path\n");
    return 1;
  }
  char exe_path[PATH_MAX];
  if (!realpath(raw_exe, exe_path)) {
    snprintf(exe_path, sizeof(exe_path), "%s", raw_exe);
  }

  char macos_dir[PATH_MAX];
  snprintf(macos_dir, sizeof(macos_dir), "%s", exe_path);
  char *slash = strrchr(macos_dir, '/');
  if (!slash) return 1;
  *slash = '\0';

  char contents_dir[PATH_MAX];
  snprintf(contents_dir, sizeof(contents_dir), "%s", macos_dir);
  slash = strrchr(contents_dir, '/');
  if (!slash) return 1;
  *slash = '\0';

  char bundle_dir[PATH_MAX];
  snprintf(bundle_dir, sizeof(bundle_dir), "%s", contents_dir);
  slash = strrchr(bundle_dir, '/');
  if (!slash) return 1;
  *slash = '\0';

  char agent_js[PATH_MAX];
  char views_dir[PATH_MAX];
  char craft_bin[PATH_MAX];
  snprintf(agent_js, sizeof(agent_js), "%s/Resources/agent.js", contents_dir);
  snprintf(views_dir, sizeof(views_dir), "%s/Resources/views", contents_dir);
  snprintf(craft_bin, sizeof(craft_bin), "%s/craft-runtime", macos_dir);

  setenv("STACKS_DESKTOP_BUNDLE", bundle_dir, 1);
  setenv("STACKS_DESKTOP_EXECUTABLE", exe_path, 1);
  setenv("STACKS_DESKTOP_VIEWS", views_dir, 1);
  setenv("STACKS_DESKTOP_RUNTIME", craft_bin, 1);

  char bun_path[PATH_MAX];
  if (!find_bun(bun_path, sizeof(bun_path))) {
    const char *osa[] = {
      "/usr/bin/osascript", "-e",
      "display alert \"Bun runtime required\" message \"Install Bun via Pantry (pantry install bun) or https://bun.sh to launch this app.\" as critical",
      NULL
    };
    execv("/usr/bin/osascript", (char *const *)osa);
    return 127;
  }

  char **child_argv = (char **)calloc((size_t)argc + 3, sizeof(char *));
  if (!child_argv) return 1;
  child_argv[0] = bun_path;
  child_argv[1] = agent_js;
  for (int i = 1; i < argc; i++) {
    child_argv[i + 1] = argv[i];
  }
  child_argv[argc + 1] = NULL;

  execv(bun_path, child_argv);
  perror("execv(bun)");
  return 127;
}
`

// 1. Build deduplicated STX views into workDir/views
console.log(`[thin-desktop] Building views for ${config.appName} v${config.version}...`)
run('bun', ['app/Desktop/build-views.ts'], { DESKTOP_VIEWS_OUT: viewsOut })

// 2. Resolve 2.1 MB craft-webview runtime
const craftWebview = resolveCraftWebview()
const runtimeFlags = probeCraftFlags(craftWebview)
const rev = (() => {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  }
  catch {
    return undefined
  }
})()

const manifest = webviewManifest(config, {
  runtime: 'beside',
  runtimeFlags,
  sourceRevision: rev,
})

// 3. Bundle minified ESM agent (~45 KB, zero Bun runtime embedded)
const localStacksDist = process.env.STACKS_DESKTOP_DIST?.trim() || ''
let launcherImport = '@stacksjs/desktop-build/webview-launcher'
if (localStacksDist && existsSync(join(localStacksDist, 'webview-launcher.js'))) {
  const localLibDir = join(workDir, 'desktop-lib')
  mkdirSync(localLibDir, { recursive: true })
  execFileSync('cp', ['-R', `${localStacksDist}/.`, localLibDir])
  launcherImport = join(localLibDir, 'webview-launcher.js')
}

const agentEntry = resolve(root, config.agent.entry || 'app/Desktop/Agent.ts')
const entryFile = join(workDir, 'thin-entry.ts')
writeFileSync(entryFile, [
  `import { dirname, join } from 'node:path'`,
  `import process from 'node:process'`,
  `import { runWebviewApp } from ${JSON.stringify(launcherImport)}`,
  `const manifest = ${JSON.stringify(manifest)}`,
  `const viewsDir = process.env.STACKS_DESKTOP_VIEWS || join(dirname(process.env.STACKS_DESKTOP_EXECUTABLE || process.execPath), '../Resources/views')`,
  `const code = await runWebviewApp({`,
  `  manifest,`,
  `  views: { kind: 'static', dir: viewsDir },`,
  `  module: () => import(${JSON.stringify(agentEntry)}),`,
  `})`,
  `process.exit(code)`,
].join('\n'))

const bundledAgent = join(workDir, 'agent.js')
console.log('[thin-desktop] Bundling minified agent.js...')
run('bun', [
  'build',
  entryFile,
  '--target=bun',
  '--minify',
  '--external',
  '@stacksjs/router',
  '--external',
  '@stacksjs/server',
  '--external',
  '@stacksjs/config',
  '--external',
  '@stacksjs/config/sources',
  '--external',
  '@stacksjs/database',
  '--external',
  '@stacksjs/storage',
  '--external',
  'bun-plugin-stx/serve',
  '--outfile',
  bundledAgent,
])

// 4. Compile ~35 KB native arm64 Mach-O launcher
const launcherSrc = join(workDir, 'launcher.c')
const launcherBin = join(workDir, config.executable)
writeFileSync(launcherSrc, LAUNCHER_C)
console.log('[thin-desktop] Compiling native arm64 Mach-O launcher...')
execFileSync('/usr/bin/clang', [
  '-O2',
  '-Os',
  '-arch',
  'arm64',
  '-mmacosx-version-min=15.0',
  '-Wall',
  '-Wextra',
  launcherSrc,
  '-o',
  launcherBin,
], { stdio: 'inherit' })
execFileSync('/usr/bin/strip', ['-x', launcherBin], { stdio: 'inherit' })

// 5. Assemble .app bundle
rmSync(appPath, { recursive: true, force: true })
mkdirSync(macosDir, { recursive: true })
mkdirSync(resourcesDir, { recursive: true })

const installedLauncher = join(macosDir, config.executable)
const installedRuntime = join(macosDir, 'craft-runtime')
copyFileSync(launcherBin, installedLauncher)
chmodSync(installedLauncher, 0o755)
copyFileSync(craftWebview, installedRuntime)
chmodSync(installedRuntime, 0o755)

copyFileSync(bundledAgent, join(resourcesDir, 'agent.js'))
execFileSync('cp', ['-R', viewsOut, join(resourcesDir, 'views')])

// 6. Build optimized Retina AppIcon.icns
let iconBuilt = false
if (config.icon) {
  const iconPng = resolve(root, config.icon)
  if (existsSync(iconPng)) {
    buildOptimizedIcns(iconPng, join(resourcesDir, 'AppIcon.icns'), workDir)
    iconBuilt = true
  }
}

// 7. Write Info.plist
const bundleId = config.macos?.bundleId ?? config.appId
const extras: Record<string, string> = {}
if (config.urlSchemes?.length) {
  extras.CFBundleURLTypes = plistValue([{
    CFBundleURLName: bundleId,
    CFBundleURLSchemes: config.urlSchemes,
  }])
}
if (config.macos?.category)
  extras.LSApplicationCategoryType = plistValue(config.macos.category)

const plist = renderInfoPlist({
  appName: config.appName,
  executable: config.executable,
  bundleId,
  version: config.version,
  buildNumber: config.buildNumber,
  minimumSystemVersion: config.macos?.minimumSystemVersion ?? '15.0',
  icon: iconBuilt ? 'AppIcon' : undefined,
  localServer: true,
  extraEntries: extras,
})
writeFileSync(join(contents, 'Info.plist'), plist.xml)

// 8. Sign inside-out with Developer ID + hardened runtime
console.log(`[thin-desktop] Signing ${config.appName}.app with ${identity}...`)
const runSign = (args: string[]): void => {
  execFileSync(args[0]!, args.slice(1), { stdio: 'inherit' })
}
runSign(codesignArgs({ identity, target: installedRuntime, identifier: bundleId }))
runSign(codesignArgs({ identity, target: installedLauncher, identifier: bundleId }))
runSign(codesignArgs({ identity, target: appPath, identifier: bundleId }))
execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' })

rmSync(workDir, { recursive: true, force: true })

const sizeOut = execFileSync('du', ['-sh', appPath], { encoding: 'utf8' }).trim()
console.log(`[thin-desktop] Built ${sizeOut}`)
