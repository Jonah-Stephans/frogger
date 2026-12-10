import type { Pause, Run, WindowKind } from '../types'

// A wake into a usage window another session already used (dotfiles#99). At the wake the readings are still the
// old window's, whose reset has passed, so the first request goes out; its reply brings the new window's numbers,
// and if they are over the stop the next request pauses again. That pause is marked `isSameWindow`: the wake found
// no window to work in, so the run is still in the usage window it was in. A run counts `sinceWake`, the requests
// let through since a wake, only until the first reply's numbers are in.
//
// A pause for usage Frogger couldn't check is no usage window's: it neither starts nor ends that watch.

// The run as the wake leaves it.
export function woken(run: Run): Run {
  const { pause } = run
  if (pause?.cause === 'unchecked') return { ...run, pause: null }
  return { ...run, pause: null, sinceWake: 0 }
}

// The run after a request is let through to the model.
export function letThrough(run: Run): Run {
  const { sinceWake, ...rest } = run
  if (sinceWake === 0) return { ...rest, pause: null, sinceWake: 1 }
  return { ...rest, pause: null }
}

// The run as a new pause leaves it.
export function paused(run: Run, pause: Pause): Run {
  if (pause.cause === 'unchecked') return { ...run, pause }
  const { sinceWake, ...rest } = run
  return { ...rest, pause: sinceWake === undefined ? pause : { ...pause, isSameWindow: true } }
}

const WINDOW_NAME: Record<WindowKind, string> = { five_hour: '5-hour', seven_day: 'weekly' }

// "your 5-hour usage window was already at its stop when it reopened": always "usage window", never bare "window".
export function sameWindowPausedText(pause: Pause) {
  const names = pause.windows.map(k => WINDOW_NAME[k]).join(' and ')
  const many = pause.windows.length > 1
  const reached = many
    ? `your ${names} usage windows were already at their stops when they reopened`
    : `your ${names} usage window was already at its stop when it reopened`
  return (
    `Frogger paused this session again: ${reached}, so another session used ${many ? 'them' : 'it'}. This counts ` +
    `as the same usage window. Frogger wakes the session by itself once ${many ? 'they reopen' : 'it reopens'}. ` +
    'Type /frogger off to carry on now.'
  )
}
