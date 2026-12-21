import { usePreferredReducedMotion } from '@stacksjs/stx/composables/use-media-query'

// Keep the claim in the running bundle. It expires with the process, never on a tab switch.
let opened = false

export function takeLaunch(): boolean {
  if (opened)
    return false
  opened = true
  return !usePreferredReducedMotion().matches
}

export function playLaunch(show: (phase: 'reveal' | 'fade' | 'done') => void) {
  const motion = usePreferredReducedMotion()
  const animate = (phase: 'reveal' | 'fade', duration: number) => {
    if (motion.matches) {
      show('done')
      return
    }
    const host = (globalThis as { craft?: { animation?: { next: (options: { duration: number, curve: string }) => void } } }).craft
    host?.animation?.next?.({ duration, curve: 'easeInOut' })
    show(phase)
  }

  // The real screen mounts and starts fetching immediately under this overlay.
  const reveal = setTimeout(() => animate('reveal', 0.24), 40)
  const fade = setTimeout(() => animate('fade', 0.2), 530)
  const finish = setTimeout(() => show('done'), 750)
  return () => {
    clearTimeout(reveal)
    clearTimeout(fade)
    clearTimeout(finish)
  }
}
