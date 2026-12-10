import type { Chunk, EngineInterface, Register, SessionRateLimit, Timer, TurnStepInput, TurnStepResult } from 'claude-code'
import type { Pause, Run, WindowKind } from '../types'
import { keepRun, takeBackRun } from './kept-run'
import { letThrough, paused, sameWindowPausedText, woken } from './same-window'
import { readUsage, startRefusal, TOOL_GUARD_FAILED_TEXT, UNCHECKED_PAUSED_TEXT, uncheckedPause, uncheckedWakeText } from './fail-closed'
import { cutOff, isAnyWorking, overSoftStops, resetSubagents, softStop, wakeCutOffs } from './subagents'

// Frogger runs a session to its goal without paying for overage (dotfiles#94). While a run is on, every model
// request first checks the account's usage; at the hard stop the request is refused without calling the
// model, the main turn is cancelled, and the session waits for the window to reopen. While Frogger is off
// every hook passes its event on untouched.

const RUN = { plugin: 'frogger', key: 'run' } as const

const HARD_STOP: Record<WindowKind, number> = { five_hour: 95, seven_day: 98 }

// For a hand run: `FROGGER_TEST_THRESHOLDS=<5-hour>,<weekly>` in the session's environment replaces the hard stops.
async function hardStops($: EngineInterface): Promise<Record<WindowKind, number>> {
  const [fiveHour = NaN, weekly = NaN] = ((await $.env.get('FROGGER_TEST_THRESHOLDS')) ?? '').split(',').map(Number)
  if (!Number.isFinite(fiveHour) || !Number.isFinite(weekly)) return HARD_STOP
  return { five_hour: fiveHour, seven_day: weekly }
}

// For a hand run: `FROGGER_TEST_FORCE_STOP=<seconds>` stops the first request of a run, once, as a 5-hour stop
// whose reset is that many seconds off; after the wake the real readings decide.
async function testStopSeconds($: EngineInterface): Promise<number | undefined> {
  const seconds = Number((await $.env.get('FROGGER_TEST_FORCE_STOP')) ?? NaN)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
}

// How long after a window's reset the session wakes, so the first request lands in the new window.
const AFTER_RESET_MS = 5 * 60_000

// A window over its stop that reports no reset time is looked at again after this long.
const UNKNOWN_RESET_MS = 60 * 60_000

// The wake timer checks the clock at least this often, so time the machine spends asleep doesn't stretch the wait.
const CHECK_MS = 60_000

const WINDOW_NAME: Record<WindowKind, string> = { five_hour: '5-hour', seven_day: 'weekly' }

const TOOL_START = 'mcp__frogger__frogger_start'
const TOOL_DONE = 'mcp__frogger__frogger_done'

async function getRun($: EngineInterface): Promise<Run | null> {
  const { value = null } = await $.state.get(RUN)
  isKnownOn = value !== null
  return value
}

// Whether a run was on at the last read of the run state. A guard's `.catch` falls back on it when the state
// itself can't be read; until a read says a run is on, a failed guard lets the call go, so it never blocks a
// session with Frogger off.
let isKnownOn = false

async function isRunOn($: EngineInterface) {
  try {
    return (await getRun($)) !== null
  } catch {
    return isKnownOn
  }
}

// The pause a guard that threw refuses under: the one in force, or a new one as for usage it couldn't check.
async function pauseForFailedGuard($: EngineInterface): Promise<Pause | null> {
  try {
    const run = await getRun($)
    if (run === null) return null
    const now = await $.clock.now()
    if (run.pause !== null && now < run.pause.until) return run.pause
    return await startPause($, run, uncheckedPause(now), now)
  } catch {
    return null
  }
}

const isGuarded = (w: SessionRateLimit): w is SessionRateLimit & { kind: WindowKind } => w.kind in HARD_STOP

// The windows over their hard stop now, with when each resets, or null when the usage couldn't be read. A window
// whose reset time has passed counts as reset: Claude Code drops it from the readings then, and a stale reading
// must not hold a run that is free to go.
async function overStops($: EngineInterface, now: number) {
  const rateLimits = await readUsage($)
  if (rateLimits === null) return null
  const stops = await hardStops($)
  return rateLimits
    .filter(isGuarded)
    .map(w => ({ kind: w.kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt ? Date.parse(w.resetsAt) : undefined }))
    .filter(w => w.percentUsed >= stops[w.kind] && !(w.resetsAt !== undefined && w.resetsAt <= now))
}

// Whether the run must stop now, and until when: the pause in force, or a new one when a window is over its stop.
async function verdict($: EngineInterface): Promise<Pause | null> {
  const run = await getRun($)
  if (run === null) return null
  const now = await $.clock.now()
  if (run.pause !== null && now < run.pause.until) return run.pause
  if (run.isTestStopSpent !== true) {
    const seconds = await testStopSeconds($)
    if (seconds !== undefined) {
      const until = now + seconds * 1000 + AFTER_RESET_MS
      return startPause($, { ...run, isTestStopSpent: true }, { until, windows: ['five_hour'] }, now)
    }
  }
  const over = await overStops($, now)
  if (over === null) return startPause($, run, uncheckedPause(now), now)
  if (over.length === 0) {
    const after = letThrough(run)
    if (run.pause !== null || run.sinceWake !== after.sinceWake) await keepRun($, after)
    return null
  }
  const wakeAt = (w: (typeof over)[number]) => (w.resetsAt !== undefined ? w.resetsAt + AFTER_RESET_MS : now + UNKNOWN_RESET_MS)
  return startPause($, run, { until: Math.max(...over.map(wakeAt)), windows: over.map(w => w.kind) }, now)
}

// At the soft stop the agent ends its turn at a clean point. Once the main turn has ended with no sub-agent still
// working, the session pauses until the windows past their soft stop reopen, so it isn't left idle with no wake.
async function pauseAtSoftStop($: EngineInterface) {
  const run = await getRun($)
  const now = await $.clock.now()
  if (run === null || (run.pause !== null && now < run.pause.until)) return
  const over = await overSoftStops($)
  if (over.length === 0 || (await isAnyWorking($))) return
  const wakeAt = (w: (typeof over)[number]) => (w.resetsAt !== undefined ? w.resetsAt + AFTER_RESET_MS : now + UNKNOWN_RESET_MS)
  await startPause($, run, { until: Math.max(...over.map(wakeAt)), windows: over.map(w => w.kind) }, now)
}

async function startPause($: EngineInterface, run: Run, pause: Pause, now: number) {
  const after = paused(run, pause)
  await keepRun($, after)
  armWake($, pause.until, now)
  return after.pause ?? pause
}

// The wake timer. A module reload drops it; the pause in session state outlives the reload.
let wakeTimer: Timer | undefined

function cancelWake() {
  wakeTimer?.cancel()
  wakeTimer = undefined
}

// Wakes the session at `until`, judged by the wall clock: each check waits at most CHECK_MS.
function armWake($: EngineInterface, until: number, now: number) {
  cancelWake()
  const check = async () => {
    const at = await $.clock.now()
    if (at < until) {
      wakeTimer = $.clock.after(Math.min(until - at, CHECK_MS), () => void check())
      return
    }
    wakeTimer = undefined
    await wake($, until)
  }
  wakeTimer = $.clock.after(Math.max(0, Math.min(until - now, CHECK_MS)), () => void check())
}

async function rearmWake($: EngineInterface) {
  const run = await takeBackRun($)
  if (run?.pause) armWake($, run.pause.until, await $.clock.now())
}

// Ends the run, its wait included.
async function endRun($: EngineInterface) {
  cancelWake()
  await keepRun($, null)
  await resetSubagents($)
}

async function wake($: EngineInterface, until: number) {
  const run = await getRun($)
  if (run === null || run.pause === null || run.pause.until !== until) return
  await keepRun($, woken(run))
  await $.prompt.submit({ text: wakeText(run.pause, run.goal) + (await wakeCutOffs($)) })
}

// "your 5-hour usage window is", "your 5-hour and weekly usage windows are": always "usage window", since a bare
// "window" reads as a window on screen.
function windowsText(kinds: WindowKind[]) {
  const names = kinds.map(k => WINDOW_NAME[k]).join(' and ')
  return kinds.length > 1 ? `your ${names} usage windows are` : `your ${names} usage window is`
}

function pausedText(pause: Pause) {
  if (pause.cause === 'unchecked') return UNCHECKED_PAUSED_TEXT
  if (pause.isSameWindow === true) return sameWindowPausedText(pause)
  const [stop, reopens] = pause.windows.length > 1 ? ['their stops', 'they reopen'] : ['its stop', 'it reopens']
  return (
    `Frogger paused this session: ${windowsText(pause.windows)} at ${stop}. Frogger wakes the session by itself ` +
    `once ${reopens}. Type /frogger off to carry on now.`
  )
}

const wakeText = (pause: Pause, goal: string) =>
  pause.cause === 'unchecked' ? uncheckedWakeText(goal) : `Frogger woke this session: ${windowsText(pause.windows)} open again. Carry on toward the goal: ${goal}`

const TOOLS = [
  {
    name: 'frogger_start',
    description:
      'Starts a Frogger run toward a goal, once the frogger skill has made sure what "done" means. Pass the goal and what done means.',
    inputSchema: {
      type: 'object',
      properties: { goal: { type: 'string', description: 'The goal and what counts as done' } },
      required: ['goal'],
    },
  },
  { name: 'frogger_done', description: 'Ends the Frogger run: call it once the goal is met.' },
]

export const register: Register = on => {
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
    return result
  })

  // `/frogger` is the plugin's skill, run as `frogger:frogger`. `/frogger off` is answered here, with no model
  // call; anything else goes on to load the skill with the goal.
  on('command.run', { command: 'frogger:frogger' }, async ($, e, next) => {
    if (e.args.trim() !== 'off') return next(e)
    if ((await getRun($)) === null) return { text: "Frogger isn't on." }
    await endRun($)
    return { text: 'Frogger is off. Nothing will pause or wake this session.' }
  })

  // While paused nothing runs: no tool that spends, and none that could wake the session early (ScheduleWakeup,
  // CronCreate, a sleeping Bash command).
  on('tool.call', async ($, e, next) => {
    const run = await getRun($)
    // Frogger's own $.tool.call (TaskStop at the hard stop) never reaches this hook: a plugin's own hooks skip it.
    if (run === null) return next(e)
    if (run.pause === null || (await $.clock.now()) >= run.pause.until) {
      const deny = await softStop($, e)
      return deny === undefined ? next(e) : { deny }
    }
    return { deny: 'Frogger has paused this session until the usage window reopens, and wakes it by itself then.' }
  }).catch(async ($, e, next) => (next.called || !(await isRunOn($)) ? next(e) : { deny: TOOL_GUARD_FAILED_TEXT }))

  on('tool.call', { tool: TOOL_START }, async ($, e) => {
    const goal = typeof e.goal === 'string' ? e.goal.trim() : ''
    if (goal === '') return { deny: 'frogger_start needs the goal, with what counts as done.' }
    const run = await getRun($)
    if (run !== null) return { result: `Frogger is already on, for: ${run.goal}` }
    const refusal = await startRefusal($)
    if (refusal !== null) return { deny: refusal }
    await keepRun($, { goal, pause: null })
    await resetSubagents($)
    return { result: `Frogger is on. Goal: ${goal}` }
  })

  on('tool.call', { tool: TOOL_DONE }, async $ => {
    if ((await getRun($)) === null) return { result: "Frogger isn't on." }
    await endRun($)
    return { result: 'Frogger is off: the run is over.' }
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) await pauseAtSoftStop($).catch(error => $.ui.log(`frogger: ${String(error)}`))
    return result
  })

  on('turn.step', async function* ($, e, next) {
    const pause = await verdict($)
    if (pause === null) return yield* next(e)
    return yield* refuse($, e, pausedText(pause))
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
