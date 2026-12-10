import type { EngineInterface, SessionRateLimit } from 'claude-code'
import type { Run, WindowKind } from '../types'
import { accountReadings } from './account'

// A run's usage windows (dotfiles#98). The run starts in usage window 1; each pause for the 5-hour or weekly limit
// followed by a resume moves it to the next, a weekly wait counting as one. It may use `cap` of them, 3 unless the
// user chose another number.

export const DEFAULT_CAP = 3

export const windowOf = (run: Run) => run.window ?? 1
export const capOf = (run: Run) => run.cap ?? DEFAULT_CAP

// "1 usage window", "3 usage windows"
export const usageWindows = (n: number) => `${n} usage window${n === 1 ? '' : 's'}`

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

// How far below each hard stop the soft stop sits: 5-hour 90 to 95, weekly 95 to 98. Measured from the hard stops in
// force, so a hand run's FROGGER_TEST_THRESHOLDS moves both.
const SOFT_GAP: Record<WindowKind, number> = { five_hour: 5, seven_day: 3 }

const RUN = { plugin: 'frogger', key: 'run' } as const

// Whether a usage window is at its soft stop now; a reading whose reset has passed counts as reset.
async function atSoftStop($: EngineInterface, hard: Record<WindowKind, number>) {
  const [readings, now] = await Promise.all([accountReadings($), $.clock.now()])
  return readings.some((w: SessionRateLimit) => {
    if (w.kind !== 'five_hour' && w.kind !== 'seven_day') return false
    if (w.resetsAt !== undefined && Date.parse(w.resetsAt) <= now) return false
    return w.percentUsed >= hard[w.kind] - SOFT_GAP[w.kind]
  })
}

// The run, when it is in its last usage window, not paused, and at a soft stop (or already told it is): it is about
// to end.
async function endingRun($: EngineInterface, hard: Record<WindowKind, number>): Promise<Run | null> {
  const { value: run = null } = await $.state.get(RUN)
  if (run === null || run.pause !== null || !isLastWindow(run)) return null
  return run.isCapTold === true || (await atSoftStop($, hard)) ? run : null
}

const toldText = (run: Run) =>
  `Frogger: this run is in its last usage window (${windowOf(run)} of ${capOf(run)}), and that usage window is ` +
  'nearly used up. Start no new work. Tell the user where things stand: what is done and what is left. Then end ' +
  'your turn: the run ends with it, and nothing will wake this session.'

const reportText = (run: Run) =>
  `Frogger ended the run: it has used its ${usageWindows(capOf(run))}. Start no new work. Tell the user where things ` +
  `stand toward the goal (${run.goal}): what is done and what is left.`

// Tools the cap's notice applies to: every one but Frogger's own, so frogger_done stays callable. (A matcher, as a
// plugin may hook an event only once without one.)
export const NOT_FROGGER = /^(?!mcp__frogger__)/

// When the last usage window reaches its soft stop the run ends for good. The main agent is told once, on its next
// tool call, to report and end its turn: this is that notice, or undefined. Running sub-agents are let finish.
export async function capNotice($: EngineInterface, hard: Record<WindowKind, number>): Promise<string | undefined> {
  const run = await endingRun($, hard)
  if (run === null || run.isCapTold === true) return undefined
  await $.state.set(RUN, { ...run, isCapTold: true })
  return toldText(run)
}

// At the end of a main turn: the run ends with it when the last usage window is at its soft stop, and if the agent
// wasn't told yet, it is asked to report. Returns the line shown beneath the turn's answer, or undefined.
export async function capEnd($: EngineInterface, hard: Record<WindowKind, number>): Promise<string | undefined> {
  const run = await endingRun($, hard)
  if (run === null) return undefined
  await $.state.set(RUN, null)
  // Not from inside the hook: a submit waits for the session to go idle, which this turn's end is holding up.
  if (run.isCapTold !== true) $.clock.after(0, () => void $.prompt.submit({ text: reportText(run) }))
  return `Frogger ended the run: it has used its ${usageWindows(capOf(run))}.`
}
