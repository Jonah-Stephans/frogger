import type { WindowKind } from '../types'

// How Frogger names usage windows to the user and the agent. Always "usage window": a bare "window" reads as a window
// on screen.

const WINDOW_NAME: Record<WindowKind, string> = { five_hour: '5-hour', seven_day: 'weekly' }

// "your 5-hour usage window", "your 5-hour and weekly usage windows"
export function windowsName(kinds: readonly WindowKind[]) {
  const names = kinds.map(k => WINDOW_NAME[k]).join(' and ')
  return `your ${names} usage window${kinds.length > 1 ? 's' : ''}`
}

// "your 5-hour usage window is", "your 5-hour and weekly usage windows are"; with `past`, "was" and "were".
export function windowsAre(kinds: readonly WindowKind[], past = false) {
  const verb = kinds.length > 1 ? (past ? 'were' : 'are') : past ? 'was' : 'is'
  return `${windowsName(kinds)} ${verb}`
}
