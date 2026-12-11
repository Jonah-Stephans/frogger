import type { EngineInterface } from 'claude-code'
import type { PairedCommand, Pause, Run } from '../types'
import { readUsage } from './fail-closed'
import { getRun, keepRun } from './run'
import { windowText } from './windows'
import { clockTime } from './wording'

// The run's start (docs/decisions.md). A run can start later than it is turned on: `/frogger at 7:20am <goal>` turns
// it on now and waits, as in a pause, until the start time, sending nothing to the model; then Frogger starts the
// work itself. A slash command the user paired with the goal (`/frogger at 7:20am /pk-implements 412`) is run by
// Frogger, as if the user typed it, whenever the run starts: a skill the model may not start
// (`disable-model-invocation`) runs this way, where the agent's Skill tool is refused. After a wake the agent carries
// on with the skill's instructions already in the conversation, so the command isn't run again.

// How long after a usage window's reset the session wakes, or a run set to start "at the reset" starts, so the first
// request lands in the new usage window.
export const AFTER_RESET_MS = 5 * 60_000

// The furthest off a start may be.
const MAX_AHEAD_MS = 7 * 24 * 60 * 60_000

// A start this late or later says how late it is. The wake checks the clock every minute, so a few minutes is normal.
const LATE_MS = 10 * 60_000

// `frogger_start`'s input for the start.
export const START_PROPERTIES = {
  startAt: {
    type: 'string',
    description:
      'When the run starts, if the user gave a time: "07:20" or "7:20pm" (the next time the clock shows it), ' +
      '"2026-12-11 07:20" (a local date and time), "+90" (minutes from now), or "reset" (5 minutes after the 5-hour ' +
      'usage window resets). Leave it out to start now.',
  },
  command: {
    type: 'string',
    description:
      'The slash command the user paired with the goal, exactly as typed ("/pk-implements 412"). Frogger runs it ' +
      'itself when the run starts; leave it out when there is none.',
  },
} as const

export const scheduledPause = (until: number): Pause => ({ until, windows: [], cause: 'scheduled' })

const FORMS = 'Give the start time as "07:20" or "7:20pm", "2026-12-11 07:20", "+90" (minutes from now), or "reset".'

// When the run starts, from `frogger_start`'s `startAt`: `{}` for now, or why Frogger can't start then.
export async function startTimeFrom($: EngineInterface, startAt: unknown, now: number): Promise<{ at?: number } | { deny: string }> {
  if (startAt === undefined || startAt === null || startAt === '') return {}
  if (typeof startAt !== 'string') return { deny: `The start time is text; ${JSON.stringify(startAt)} isn't. ${FORMS}` }
  const text = startAt.trim().toLowerCase()
  const at = text === 'reset' ? await atReset($) : parseTime(text, now)
  if (typeof at === 'object') return at
  if (at === undefined) return { deny: `Frogger can't read the start time "${startAt}". ${FORMS}` }
  if (at <= now) return { deny: `The start time "${startAt}" is in the past. ${FORMS}` }
  if (at - now > MAX_AHEAD_MS) return { deny: `The start time "${startAt}" is more than 7 days off; Frogger starts a run within 7 days.` }
  return { at }
}

// 5 minutes after the 5-hour usage window resets, as the last response reported it.
async function atReset($: EngineInterface): Promise<number | { deny: string }> {
  const fiveHour = (await readUsage($))?.find(w => w.kind === 'five_hour')
  const reset = fiveHour?.resetsAt === undefined ? NaN : Date.parse(fiveHour.resetsAt)
  if (Number.isNaN(reset)) {
    return { deny: "Frogger can't set the start time to the reset: your 5-hour usage window reports no reset time. " + FORMS }
  }
  return reset + AFTER_RESET_MS
}

// A local clock time ("07:20", "7:20pm": its next occurrence), a local date and time, or minutes from now ("+90").
function parseTime(text: string, now: number): number | undefined {
  const minutes = /^\+(\d+)$/.exec(text)
  if (minutes !== null) return Number(minutes[1]) >= 1 ? now + Number(minutes[1]) * 60_000 : undefined
  const match = /^(?:(\d{4})-(\d{2})-(\d{2})[ t])?(\d{1,2}):(\d{2})\s*(am|pm)?$/.exec(text)
  if (match === null) return undefined
  const [, year, month, day, hourText = '', minuteText = '', half] = match
  let hour = Number(hourText)
  const minute = Number(minuteText)
  if (minute > 59) return undefined
  if (half !== undefined) {
    if (hour < 1 || hour > 12) return undefined
    hour = (hour % 12) + (half === 'pm' ? 12 : 0)
  } else if (hour > 23) return undefined
  if (year !== undefined) {
    const date = new Date(Number(year), Number(month) - 1, Number(day), hour, minute)
    const isReal = date.getFullYear() === Number(year) && date.getMonth() === Number(month) - 1 && date.getDate() === Number(day)
    return isReal ? date.getTime() : undefined
  }
  const today = new Date(now)
  const on = (days: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days, hour, minute).getTime()
  return on(0) > now ? on(0) : on(1)
}

// The command the user paired with the goal, as the session lists it: `{}` when there is none, or why Frogger can't
// run it. Checked when the run is set up, so a typo is caught then, not at the start.
export async function commandFrom($: EngineInterface, command: unknown): Promise<{ command?: PairedCommand } | { deny: string }> {
  if (command === undefined || command === null || command === '') return {}
  const match = typeof command === 'string' ? /^\/(\S+)\s*([\s\S]*)$/.exec(command.trim()) : null
  if (match === null) return { deny: `${JSON.stringify(command)} isn't a slash command. Pass the command as typed: "/pk-implements 412".` }
  const [, typed = '', args = ''] = match
  const names = (await $.command.list()).map(c => c.name)
  const name = names.find(n => n === typed) ?? names.find(n => n.endsWith(`:${typed}`))
  if (name === undefined) {
    return { deny: `This session has no /${typed} command, so Frogger can't run it. Check the name with the user.` }
  }
  return { command: { name, args: args.trim() } }
}

// What the agent is told when it sets up a run with a start time.
export const scheduledText = (at: number, now: number) => `Frogger starts this run at ${clockTime(at, now)}.`

// The refusal while the run waits for its start.
export const waitingText = (pause: Pause, now: number) =>
  `${scheduledText(pause.until, now)} Nothing runs until then. Type /frogger now to start it now, or /frogger off ` +
  'to cancel it.'

// "2 hours 10 minutes"
function duration(ms: number) {
  const minutes = Math.round(ms / 60_000)
  const [h, m] = [Math.floor(minutes / 60), minutes % 60]
  const part = (n: number, unit: string) => (n === 0 ? [] : [`${n} ${unit}${n === 1 ? '' : 's'}`])
  return [...part(h, 'hour'), ...part(m, 'minute')].join(' ')
}

// "Frogger started this run, in usage window 1 of 3.", saying how late when it is.
export function startedText(run: Run, lateMs: number) {
  const late = lateMs >= LATE_MS ? ` ${duration(lateMs)} late (this machine slept or the session was closed)` : ''
  return `Frogger started this run${late}, in ${windowText(run)}.`
}

// Starts the run's work: Frogger runs the paired command, as if the user typed it, once and with `started` (when
// given) as a transcript line; with no command, it prompts the agent toward the goal.
export async function startWork($: EngineInterface, run: Run, started?: string) {
  if (run.command === undefined) {
    await $.prompt.submit({ text: `${started ?? 'Frogger started this run.'} Start the work: ${run.goal}` })
    return
  }
  const { command, ...rest } = run
  await keepRun($, rest)
  if (started !== undefined) $.ui.log(started)
  await $.command.run({ command: command.name, args: command.args })
}

// A run that started at once runs its paired command once the turn that set it up ends (the command waits for the
// session to be idle), or at a session's start if a restart came first.
export async function runPairedCommand($: EngineInterface) {
  const run = await getRun($)
  if (run !== null && run.pause === null && run.command !== undefined) await startWork($, run)
}

// What the agent is told when Frogger will run the paired command of a run that starts at once.
export const pairedText = (command: PairedCommand) =>
  `Frogger runs /${command.name}${command.args === '' ? '' : ` ${command.args}`} itself once this turn ends, as if ` +
  `the user typed it. Don't run /${command.name} yourself: end your turn now.`
