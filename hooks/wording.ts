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

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// A clock time in the user's local time and format, as the mod's runtime has them (its time zone and LANG's locale:
// "3:40 PM" in en-US, "15:40" in en-GB), with the weekday when it isn't today ("Fri 3:40 PM"), as a weekly wait can
// be days long. Without Intl, a 12-hour time.
export function clockTime(at: number, now: number) {
  const date = new Date(at)
  const isToday = date.toDateString() === new Date(now).toDateString()
  try {
    const text = date.toLocaleString(undefined, { ...(isToday ? {} : { weekday: 'short' }), hour: 'numeric', minute: '2-digit' })
    // Some locales put a narrow or no-break space before AM/PM; the terminal draws a plain one more reliably.
    return text.replace(/[\u202f\u00a0]/g, ' ')
  } catch {
    const h = date.getHours()
    const time = `${h % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
    return isToday ? time : `${WEEKDAYS[date.getDay()]} ${time}`
  }
}
