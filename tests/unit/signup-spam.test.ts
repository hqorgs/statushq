// Signup spam reached a sibling HQ app: names like "Rekor 70.000 TL bonus!
// https://bit.ly/..." registered against victims' addresses, so the welcome
// email delivered the link. These pin the layers that stop it here.
import { describe, expect, it } from 'bun:test'
import { displayNameProblem } from '@stacksjs/auth'
import { createHoneypot } from '../../resources/data/honeypot'

const spamNames = [
  '💰Rekor 70.000 TL bonus! Ucretsiz hesabini ac ve parayi aninda katla! https://bit.ly/4gqgm1l 💰',
  'Free bonus at www.example-casino.ru',
  'claim example.ru/bonus',
]
const realNames = ['Ada Lovelace', 'J.R.R. Tolkien', 'Mary-Jane O\'Neil', 'Zoë Saldaña', 'Glenn Michael Torregosa', 'E2E Smoke']

describe('signup spam', () => {
  // The framework's register() refuses these before it writes anything, so
  // `user:registered` (and with it the welcome email) never fires for them.
  it('refuses a link in a name and leaves real names alone', () => {
    for (const name of spamNames) expect(displayNameProblem(name)).toBe('link')
    for (const name of realNames) expect(displayNameProblem(name)).toBeNull()
  })

  it('reports the trap value and how long the form was open', () => {
    let clock = 1000
    const honeypot = createHoneypot(() => clock)
    clock = 5000
    expect(honeypot.fields()).toEqual({ _hp: '', _renderedMs: 4000 })
    honeypot.set('http://x')
    expect(honeypot.fields()._hp).toBe('http://x')
  })

  // The page posts to POST /register (the framework route, which resolves to
  // app/Actions/Auth/RegisterAction). POST /api/register is this app's own
  // route to the same action, plain honeypot because scripts/e2e-smoke.ts
  // registers there without the fields.
  it('guards POST /api/register and registers the middleware alias', async () => {
    expect(await Bun.file('routes/api.ts').text()).toContain('route.post(\'/register\', \'Actions/Auth/RegisterAction\').middleware(\'honeypot\')')
    expect(await Bun.file('app/Middleware.ts').text()).toContain('\'honeypot\': \'Honeypot\'')
  })

  // The app's RegisterAction is the framework's, then a team. Nothing of its
  // own runs before the framework has accepted the name.
  it('registers through the framework action before doing anything of its own', async () => {
    const action = await Bun.file('app/Actions/Auth/RegisterAction.ts').text()
    expect(action).toContain('from \'@stacksjs/defaults/app/Actions/Auth/RegisterAction.ts\'')
    expect(action).not.toContain('await register(')
    expect(action.indexOf('FrameworkRegisterAction.handle(request)')).toBeGreaterThan(-1)
    expect(action.indexOf('FrameworkRegisterAction.handle(request)')).toBeLessThan(action.indexOf('createPersonalTeam('))
  })

  it('sends the trap and timing fields from the signup page', async () => {
    const page = await Bun.file('resources/views/register.stx').text()
    expect(page).toContain('...honeypot.fields()')
    expect(page).toContain('@input="honeypot.set($event.target.value)"')
    expect(page).not.toContain('storage/framework')
  })
})
