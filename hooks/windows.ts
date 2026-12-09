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

// `frogger_start`'s input for the cap: how many usage windows, and whether the user confirmed a number above the
// default (the skill repeats it back to them first, so a typo like 30 is caught).
export const CAP_PROPERTIES = {
  cap: { type: 'integer', minimum: 1, description: `How many usage windows the run may use, if the user gave a number (${DEFAULT_CAP} if not)` },
  capConfirmed: { type: 'boolean', description: `True once the user has confirmed a cap above ${DEFAULT_CAP} that you repeated back to them` },
} as const

// The cap `frogger_start` was given, or why it can't start with it.
export function capFrom(input: { cap?: unknown; capConfirmed?: unknown }): { cap: number } | { deny: string } {
  const { cap = DEFAULT_CAP, capConfirmed } = input
  if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1) {
    return { deny: `The cap is a whole number of usage windows, 1 or more; ${JSON.stringify(cap)} isn't one.` }
  }
  if (cap > DEFAULT_CAP && capConfirmed !== true) {
    return {
      deny:
        `A cap of ${cap} usage windows is above the usual ${DEFAULT_CAP}. Repeat it back to the user ("up to ${cap} ` +
        `usage windows") and wait for them to confirm it, then call frogger_start again with capConfirmed: true.`,
    }
  }
  return { cap }
}
