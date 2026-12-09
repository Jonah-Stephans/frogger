import type { Run } from '../types'

// A run's usage windows (dotfiles#98). The run starts in usage window 1; each pause for the 5-hour or weekly limit
// followed by a resume moves it to the next, a weekly wait counting as one. It may use `cap` of them, 3 unless the
// user chose another number.

export const DEFAULT_CAP = 3

export const windowOf = (run: Run) => run.window ?? 1
export const capOf = (run: Run) => run.cap ?? DEFAULT_CAP

// "usage window 2 of 3"
export const windowText = (run: Run) => `usage window ${windowOf(run)} of ${capOf(run)}`

// The run once its pause is over. A pause for a usage limit moves it to the next usage window; any other pause
// (a battery pause, say) has no `windows` and keeps it where it was.
export function resumed(run: Run): Run {
  const isLimit = run.pause !== null && run.pause.windows.length > 0
  return { ...run, pause: null, window: windowOf(run) + (isLimit ? 1 : 0) }
}

// Whether the run is in the last usage window it may use: a stop there ends the run instead of pausing it.
export const isLastWindow = (run: Run) => windowOf(run) >= capOf(run)
