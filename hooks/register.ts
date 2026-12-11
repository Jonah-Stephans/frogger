import type { Chunk, EngineInterface, Register, TurnStepInput, TurnStepResult } from 'claude-code'
import type { Pause, Run } from '../types'
import { cancelRunTimer, endRun, getRun, isRunOn, keepRun, keepRunAtClose, setRunTimer, takeBackRun } from './run'
import {
  commandFrom,
  pairedText,
  runPairedCommand,
  scheduledPause,
  scheduledText,
  soon,
  START_PROPERTIES,
  startedText,
  startTimeFrom,
  startWork,
  waitingDeny,
  waitingText,
} from './start'
import { letThrough, paused, sameWindowPausedText, woken } from './same-window'
import { startRefusal, TOOL_GUARD_FAILED_TEXT, UNCHECKED_PAUSED_TEXT, uncheckedPause, uncheckedWakeText } from './fail-closed'
import {
  AFTER_RESET_MS,
  CAP_PROPERTIES,
  capEnd,
  capFrom,
  capNotice,
  capOf,
  endsRun,
  isLastWindow,
  nextWindow,
  usageWindows,
  windowOf,
  windowText,
} from './windows'
import { cutOff, isAnyWorking, resetSubagents, softStop, wakeCutOffs } from './subagents'
import { overStop, readStop, type Over } from './stops'
import { clockTime, windowsAre, windowsName } from './wording'
import { registerKeepAwake, restartKeepAwake, startKeepAwake, stopKeepAwake } from './keep-awake'
import { registerBand } from './band'
import { BATTERY_PAUSED_TEXT, BATTERY_TOOL_DENY, holdForBattery, isInForce, startBatteryCheck } from './battery'

// Frogger runs a session to its goal without paying for overage (dotfiles#94). While a run is on, every model
// request first checks the account's usage; at the hard stop the request is refused without calling the
// model, the main turn is cancelled, and the session waits for the window to reopen. While Frogger is off
// every hook passes its event on untouched.

// For a hand run: `FROGGER_TEST_FORCE_STOP=<seconds>` stops the first request of a run, once, as a 5-hour stop
// whose reset is that many seconds off; after the wake the real readings decide.
async function testStopSeconds($: EngineInterface): Promise<number | undefined> {
  const seconds = Number((await $.env.get('FROGGER_TEST_FORCE_STOP')) ?? NaN)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
}

// A window over its stop that reports no reset time is looked at again after this long.
const UNKNOWN_RESET_MS = 60 * 60_000

// The wake timer checks the clock at least this often, so time the machine spends asleep doesn't stretch the wait.
const CHECK_MS = 60_000

const TOOL_START = 'mcp__frogger__frogger_start'
const TOOL_DONE = 'mcp__frogger__frogger_done'

// The pause a guard that threw refuses under: the one in force, or a new one as for usage it couldn't check.
async function pauseForFailedGuard($: EngineInterface): Promise<Pause | null> {
  try {
    const run = await getRun($)
    if (run === null) return null
    const now = await $.clock.now()
    if (isInForce(run.pause, now)) return run.pause!
    return await startPause($, run, uncheckedPause(now), now)
  } catch {
    return null
  }
}

// A stop: the pause in force, or the run's end when the stop came in its last usage window (`ended`, the run as it
// was), which nothing wakes from.
type Stop = Pause & { ended?: Run }

// Whether the run must stop now, and until when: the pause in force, or a new one when a window is over its stop.
async function verdict($: EngineInterface): Promise<Stop | null> {
  const run = await getRun($)
  if (run === null) return null
  const now = await $.clock.now()
  if (isInForce(run.pause, now)) return run.pause!
  // A start whose wake was lost (the machine slept past it and someone typed first) starts from a timer, as
  // `/frogger now` does, and this request is refused: the start's own prompt or command comes next.
  if (run.pause?.cause === 'scheduled') {
    startSoon($, run.pause.until)
    return run.pause
  }
  if (run.isTestStopSpent !== true) {
    const seconds = await testStopSeconds($)
    if (seconds !== undefined) {
      const until = now + seconds * 1000 + AFTER_RESET_MS
      return startPause($, { ...run, isTestStopSpent: true }, { until, windows: ['five_hour'] }, now)
    }
  }
  const reading = await readStop($, 'hard')
  if (!reading.isReadable) return startPause($, run, uncheckedPause(now), now)
  if (reading.over.length === 0) {
    // A pause that ran out with its wake lost (a reload) is over now: the run moves on as at a wake.
    const after = letThrough(run.pause === null ? run : { ...run, window: nextWindow(run) })
    if (run.pause !== null || run.sinceWake !== after.sinceWake) await keepRun($, after)
    return null
  }
  return pauseUntilReopen($, run, reading.over, now)
}

// Pauses the run until the usage windows over a stop reopen: the latest reset plus AFTER_RESET_MS (a window that
// reports no reset is looked at again after UNKNOWN_RESET_MS).
function pauseUntilReopen($: EngineInterface, run: Run, over: Over[], now: number): Promise<Stop> {
  const wakeAt = (w: Over) => (w.resetsAt !== undefined ? w.resetsAt + AFTER_RESET_MS : now + UNKNOWN_RESET_MS)
  return startPause($, run, { until: Math.max(...over.map(wakeAt)), windows: over.map(w => w.kind) }, now)
}

// At the soft stop the agent ends its turn at a clean point. Once the main turn has ended with no sub-agent still
// working, the session pauses until the windows past their soft stop reopen, so it isn't left idle with no wake.
async function pauseAtSoftStop($: EngineInterface) {
  const run = await getRun($)
  const now = await $.clock.now()
  if (run === null || isInForce(run.pause, now)) return
  const over = await overStop($, 'soft')
  if (over.length === 0 || (await isAnyWorking($))) return
  await pauseUntilReopen($, run, over, now)
}

// At the end of a main turn: the line shown beneath its answer when the run ended there, or undefined. Throws when the
// usage can't be read.
async function turnEnded($: EngineInterface): Promise<string | undefined> {
  const run = await getRun($)
  if (run === null) return undefined
  if (!isLastWindow(run)) {
    await pauseAtSoftStop($)
    return undefined
  }
  return capEnd($)
}

async function startPause($: EngineInterface, run: Run, pause: Pause, now: number): Promise<Stop> {
  const after = paused(run, pause)
  const kept = after.pause ?? pause
  if (isLastWindow(run) && endsRun(kept)) {
    await endRun($)
    return { ...kept, ended: run }
  }
  await keepRun($, after)
  armWake($, pause.until, now)
  return kept
}

// Wakes the session at `until`, judged by the wall clock: each check waits at most CHECK_MS.
function armWake($: EngineInterface, until: number, now: number) {
  cancelRunTimer('wake')
  const check = async () => {
    const at = await $.clock.now()
    if (at < until) {
      setRunTimer('wake', $.clock.after(Math.min(until - at, CHECK_MS), () => void check()))
      return
    }
    setRunTimer('wake', undefined)
    await wake($, until)
  }
  setRunTimer('wake', $.clock.after(Math.max(0, Math.min(until - now, CHECK_MS)), () => void check()))
}

// A battery pause has no wake of its own: the battery check lifts it or ends the run.
async function rearmWake($: EngineInterface) {
  const run = await takeBackRun($)
  if (run?.pause && run.pause.cause !== 'battery') armWake($, run.pause.until, await $.clock.now())
}

async function wake($: EngineInterface, until: number) {
  const run = await getRun($)
  if (run === null || run.pause === null || run.pause.until !== until) return
  const next = { ...woken(run), window: nextWindow(run) }
  if (await holdForBattery($, next)) return
  await keepRun($, next)
  if (run.pause.cause === 'scheduled') {
    const now = await $.clock.now()
    return startWork($, next, startedText(next, now, now - until))
  }
  await $.prompt.submit({ text: wakeText(run.pause, next) + (await wakeCutOffs($)) })
}

// `now` decides whether a start time names its weekday; a guard that threw shows the time alone. `isFirstStart`: the
// run is still in usage window 1, so a pause on the first reply after a wake came at the run's start.
function pausedText(pause: Pause, now = pause.until, isFirstStart = false) {
  if (pause.cause === 'unchecked') return UNCHECKED_PAUSED_TEXT
  if (pause.cause === 'battery') return BATTERY_PAUSED_TEXT
  if (pause.cause === 'scheduled') return waitingText(pause, now)
  if (pause.isSameWindow === true) return sameWindowPausedText(pause, isFirstStart)
  const [stop, reopens] = pause.windows.length > 1 ? ['their stops', 'they reopen'] : ['its stop', 'it reopens']
  return (
    `Frogger paused this session: ${windowsAre(pause.windows)} at ${stop}. Frogger wakes the session by itself ` +
    `once ${reopens}. Type /frogger off to carry on now.`
  )
}

// The run's last usage window is at its stop: the run is over and nothing wakes the session.
function endedText(stop: Pause, run: Run) {
  const stopped = stop.windows.length > 1 ? 'are at their stops' : 'is at its stop'
  return (
    `Frogger ended the run: ${windowsName(stop.windows)} ${stopped}, and the run has used ` +
    `its ${usageWindows(capOf(run))}. Nothing will wake this session.`
  )
}

const wakeText = (pause: Pause, run: Run) =>
  pause.cause === 'unchecked'
    ? uncheckedWakeText(run.goal)
    : `Frogger woke this session: ${windowsAre(pause.windows)} open again, and the run is in ${windowText(run)}. ` +
      `Carry on toward the goal: ${run.goal}`

// `/frogger now`: a run waiting for its start starts at once, as at its start time.
async function startNow($: EngineInterface) {
  const run = await getRun($)
  if (run?.pause?.cause !== 'scheduled') return { text: 'Frogger has no start waiting.' }
  startSoon($, run.pause.until)
  return { text: 'Frogger is starting the run now.' }
}

// Starts a run waiting for its start time (`until`) as soon as the hook asking for it is done, in place of its wake.
function startSoon($: EngineInterface, until: number) {
  cancelRunTimer('wake')
  setRunTimer('wake', soon($, () => wake($, until)))
}

const TOOLS = [
  {
    name: 'frogger_start',
    description:
      'Starts a Frogger run toward a goal, once the frogger skill has made sure what "done" means. Pass the goal and what done means, and the cap, start time and paired slash command if the user gave them.',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'The goal and what counts as done' },
        ...CAP_PROPERTIES,
        ...START_PROPERTIES,
      },
      required: ['goal'],
    },
  },
  { name: 'frogger_done', description: 'Ends the Frogger run: call it once the goal is met.' },
]

export const register: Register = on => {
  registerKeepAwake(on)
  registerBand(on)

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // Each tool on its own, so one refused registration doesn't cost the other.
    for (const tool of TOOLS) {
      try {
        await $.tool.register(tool)
      } catch (error) {
        $.ui.log(`frogger: ${tool.name} not registered: ${String(error)}`)
      }
    }
    // A reload drops the wake timer and keeps the run, and a restart keeps it in the store: arm the wake again from
    // the saved deadline.
    try {
      await rearmWake($)
    } catch (error) {
      $.ui.log(`frogger: the wake was not re-armed: ${String(error)}`)
    }
    // Keep-awake and the battery check again after a reload or a restart, while the run (taken back above) is on.
    const isOn = await isRunOn($)
    await restartKeepAwake($, isOn).catch(error => $.ui.log(`frogger: keep-awake not restarted: ${String(error)}`))
    if (isOn) startBatteryCheck($)
    // A run that started at once and was restarted before its paired command ran.
    if (isOn) soon($, () => runPairedCommand($))
    return result
  })

  // Closing the session ends the run's keep-awake; the run itself is kept for a resume within 6 hours of the later of
  // its planned wake and this close (hooks/run.ts).
  on('session.end', async ($, e, next) => {
    await stopKeepAwake($).catch(() => undefined)
    await keepRunAtClose($).catch(error => $.ui.log(`frogger: the run was not saved at the close: ${String(error)}`))
    return next(e)
  })

  // `/frogger` is the plugin's skill, run as `frogger:frogger`. `/frogger off` is answered here, with no model
  // call; anything else goes on to load the skill with the goal.
  on('command.run', { command: 'frogger:frogger' }, async ($, e, next) => {
    const args = e.args.trim()
    if (args === 'now') return startNow($)
    if (args !== 'off') return next(e)
    const run = await getRun($)
    if (run === null) return { text: "Frogger isn't on." }
    await endRun($)
    if (run.pause?.cause === 'scheduled') {
      return { text: `Frogger is off: the start at ${clockTime(run.pause.until, await $.clock.now())} is cancelled.` }
    }
    return { text: 'Frogger is off. Nothing will pause or wake this session.' }
  })

  // While paused nothing runs: no tool that spends, and none that could wake the session early (ScheduleWakeup,
  // CronCreate, a sleeping Bash command).
  // Frogger's own calls go through. One made from a timer (TaskStop at the hard stop) skips Frogger's own hooks,
  // but one made from inside another hook of Frogger's (the keep-awake task) reaches this one.
  on('tool.call', async ($, e, next) => {
    if (next.origin.plugin === $.plugin.name) return next(e)
    const run = await getRun($)
    if (run === null) return next(e)
    if (!isInForce(run.pause, await $.clock.now())) {
      // The last usage window has its own soft stop (hooks/windows.ts): the run ends there instead of pausing.
      const answer = isLastWindow(run) ? await capNotice($, e) : await softStop($, e)
      if (answer === undefined) return next(e)
      if ('deny' in answer) return answer
      // The call runs, so the agent finishes its step; the message rides beside its result.
      const result = await next(e)
      if (result.deny !== undefined) return { deny: `${result.deny}\n\n${answer.tell}` }
      return { ...result, context: [...(result.context ?? []), answer.tell] }
    }
    if (run.pause?.cause === 'battery') return { deny: BATTERY_TOOL_DENY }
    if (run.pause?.cause === 'scheduled') return { deny: waitingDeny(run.pause, await $.clock.now()) }
    return { deny: 'Frogger has paused this session until the usage window reopens, and wakes it by itself then.' }
  }).catch(async ($, e, next) => (next.called || !(await isRunOn($)) ? next(e) : { deny: TOOL_GUARD_FAILED_TEXT }))

  on('tool.call', { tool: TOOL_START }, async ($, e) => {
    const goal = typeof e.goal === 'string' ? e.goal.trim() : ''
    if (goal === '') return { deny: 'frogger_start needs the goal, with what counts as done.' }
    const run = await getRun($)
    if (run !== null) return { result: `Frogger is already on, for: ${run.goal}` }
    const cap = capFrom({ cap: e.cap, capConfirmed: e.capConfirmed })
    if ('deny' in cap) return cap
    const now = await $.clock.now()
    const start = await startTimeFrom($, e.startAt, now)
    if ('deny' in start) return start
    const paired = await commandFrom($, e.command)
    if ('deny' in paired) return paired
    const refusal = await startRefusal($)
    if (refusal !== null) return { deny: refusal }
    const pause = start.at === undefined ? null : scheduledPause(start.at)
    const isPending = pause !== null || paired.command !== undefined
    await keepRun($, { goal, pause, window: 1, cap: cap.cap, ...(isPending ? { start: { command: paired.command } } : {}) })
    await resetSubagents($)
    const warning = await startKeepAwake($)
    startBatteryCheck($)
    // A scheduled run waits for its start; its next model request is refused, which ends this turn with the start
    // time shown. A paired command of a run that starts at once runs once this turn ends.
    if (pause !== null) armWake($, pause.until, now)
    else if (paired.command !== undefined) soon($, () => runPairedCommand($))
    const isOn =
      pause === null
        ? `Frogger is on, for up to ${usageWindows(cap.cap)}. Goal: ${goal}`
        : `${scheduledText(pause.until, now)} It is on for up to ${usageWindows(cap.cap)}. Goal: ${goal}`
    const parts = [isOn, ...(pause === null && paired.command !== undefined ? [pairedText(paired.command)] : [])]
    if (warning !== undefined) parts.push(`Tell the user: ${warning}`)
    return { result: parts.join('\n\n') }
  })

  on('tool.call', { tool: TOOL_DONE }, async $ => {
    if ((await getRun($)) === null) return { result: "Frogger isn't on." }
    await endRun($)
    return { result: 'Frogger is off: the run is over.' }
  })

  // At the end of a main turn the soft stop pauses the session, or in the last usage window ends the run
  // (hooks/windows.ts). Not on a turn the user interrupted: they are there and may want to talk, and the next turn
  // that ends by itself does it. Usage that can't be read (or a check that throws) pauses the session as for usage
  // Frogger couldn't check, so a wake still comes.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined || e.isAborted) return result
    const ended = await turnEnded($).catch(async error => {
      $.ui.log(`frogger: ${String(error)}`)
      await pauseForFailedGuard($)
      return undefined
    })
    return ended === undefined ? result : { ...result, text: ended }
  })

  on('turn.step', async function* ($, e, next) {
    const stop = await verdict($)
    if (stop === null) return yield* next(e)
    if (stop.ended) return yield* refuse($, e, endedText(stop, stop.ended))
    const run = await getRun($)
    return yield* refuse($, e, pausedText(stop, await $.clock.now(), run !== null && windowOf(run) === 1))
  }).catch(async function* ($, e, next) {
    // The guard threw: with a run on, the request is refused rather than sent.
    if (next.called || !(await isRunOn($))) return yield* next(e)
    const pause = await pauseForFailedGuard($)
    return yield* refuse($, e, pause === null ? UNCHECKED_PAUSED_TEXT : pausedText(pause))
  })
}

// Answers a model request without calling the model, cancels the main turn and stops the sub-agents still working.
async function* refuse($: EngineInterface, e: TurnStepInput, text: string): AsyncGenerator<Chunk<'turn.step'>, TurnStepResult> {
  // Off the request's path, as $.prompt.submit is: stop the sub-agents still working, noting them for the wake.
  $.clock.after(0, () => void cutOff($, e.agentId).catch(error => $.ui.log(`frogger: ${String(error)}`)))
  yield { kind: 'text', index: 0, text }
  yield { kind: 'stop', stopReason: 'end_turn', usage: null }
  // Past the yields a throw would hand the rest of the stream to the model, so a failed cancel is let go: the
  // made-up response already ends the turn.
  if (e.agentId === undefined) await $.turn.abort({ turnId: e.turnId }).catch(() => undefined)
  return { turnId: e.turnId, index: e.index, answer: text, toolUses: [], stopReason: 'end_turn', usage: null }
}
