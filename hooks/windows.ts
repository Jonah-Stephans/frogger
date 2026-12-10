import type { EngineInterface, ToolCallInput } from 'claude-code'
import type { Pause, Run } from '../types'
import { keepRun } from './kept-run'
import { isAnyWorking, noteSoftStop, overSoftStops, resetSubagents, type SoftStopAnswer } from './subagents'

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

// Whether a pause is a usage window's end: a pause for a usage limit. Not a pause for usage Frogger couldn't check,
// one on the first reply after a wake into a usage window another session used (the run is still in the window it
// was in: hooks/same-window.ts), or a battery pause (no `windows`).
export const endsRun = (pause: Pause) => pause.windows.length > 0 && pause.cause !== 'unchecked' && pause.isSameWindow !== true

// The usage window the run is in once its pause is over: the next one after a usage window's end.
export const nextWindow = (run: Run) => windowOf(run) + (run.pause !== null && endsRun(run.pause) ? 1 : 0)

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

const RUN = { plugin: 'frogger', key: 'run' } as const

// Whether a usage window is at its soft stop now ('unreadable' when usage can't be read).
async function atSoftStop($: EngineInterface): Promise<boolean | 'unreadable'> {
  return overSoftStops($).then(
    over => over.length > 0,
    () => 'unreadable' as const,
  )
}

const capText = (run: Run) =>
  `Frogger: this run is in its last usage window (${windowOf(run)} of ${capOf(run)}), and that usage window is ` +
  'nearly used up. Start no new work and launch no new sub-agents. Let the sub-agents already running finish, then ' +
  'tell the user where things stand: what is done and what is left. Then end your turn: the run ends with it, and ' +
  'nothing will wake this session.'

const reportText = (run: Run) =>
  `Frogger ended the run: it has used its ${usageWindows(capOf(run))}. Start no new work. Tell the user where ` +
  `things stand toward the goal (${run.goal}): what is done and what is left.`

// The soft stop of the run's last usage window, in place of the usual one (hooks/subagents.ts), as the run ends there
// for good. Asked by the tool-call guard while the run is on, not paused, and in its last usage window. An Agent
// launch is refused every time (also when usage can't be read); the main agent's other calls run, and the first of
// them carries the notice, when no sub-agent is running. Sub-agents' calls and Frogger's own tools run untouched.
export async function capNotice($: EngineInterface, e: ToolCallInput): Promise<SoftStopAnswer> {
  const { value: run = null } = await $.state.get(RUN)
  if (run === null) return undefined
  const isSoft = await atSoftStop($)
  if (isSoft !== 'unreadable') await noteSoftStop($, isSoft)
  if (e.tool === 'Agent') return isSoft === false ? undefined : { deny: capText(run) }
  if (isSoft !== true || e.agentId !== undefined || e.tool.startsWith('mcp__frogger__')) return undefined
  if (run.isCapTold === true || (await isAnyWorking($))) return undefined
  await keepRun($, { ...run, isCapTold: true })
  return { tell: capText(run) }
}

// At the end of a main turn in the last usage window: once it is at its soft stop and no sub-agent is running, the
// run ends, and if the agent wasn't told yet it is asked to report. Returns the line shown beneath the turn's answer,
// or undefined. Throws when the usage can't be read.
export async function capEnd($: EngineInterface): Promise<string | undefined> {
  const { value: run = null } = await $.state.get(RUN)
  if (run === null || run.pause !== null || !isLastWindow(run)) return undefined
  if (run.isCapTold !== true && (await overSoftStops($)).length === 0) return undefined
  if (await isAnyWorking($)) return undefined
  await keepRun($, null)
  await resetSubagents($)
  // Not from inside the hook: a submit waits for the session to go idle, which this turn's end is holding up.
  if (run.isCapTold !== true) $.clock.after(0, () => void $.prompt.submit({ text: reportText(run) }))
  return `Frogger ended the run: it has used its ${usageWindows(capOf(run))}.`
}
