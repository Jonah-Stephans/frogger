import type { EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'
import type { Pause, Run, WindowKind } from '../types'
import { accountReadings } from './account'
import { CAP_PROPERTIES, capEnd, capFrom, capNotice, capOf, isLastWindow, resumed, usageWindows, windowText } from './windows'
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
  return value
}

const isGuarded = (w: SessionRateLimit): w is SessionRateLimit & { kind: WindowKind } => w.kind in HARD_STOP

// The windows over their hard stop now, with when each resets. A window whose reset time has passed counts as
// reset: Claude Code drops it from the readings then, and a stale reading must not hold a run that is free to go.
async function overStops($: EngineInterface, now: number) {
  const rateLimits = await accountReadings($)
  const stops = await hardStops($)
  return rateLimits
    .filter(isGuarded)
    .map(w => ({ kind: w.kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt ? Date.parse(w.resetsAt) : undefined }))
    .filter(w => w.percentUsed >= stops[w.kind] && !(w.resetsAt !== undefined && w.resetsAt <= now))
}

// A stop: the pause in force, or the run's end when the stop came in its last usage window (`ended`, the run as it
// was), which nothing wakes from.
type Stop = Pause & { ended?: Run }

// Whether the run must stop now, and until when: the pause in force, or a new one when a window is over its stop.
async function verdict($: EngineInterface): Promise<Stop | null> {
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
  if (over.length === 0) {
    if (run.pause !== null) await $.state.set(RUN, resumed(run))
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

async function startPause($: EngineInterface, run: Run, pause: Pause, now: number): Promise<Stop> {
  if (isLastWindow(run)) {
    await endRun($)
    return { ...pause, ended: run }
  }
  await $.state.set(RUN, { ...run, pause })
  armWake($, pause.until, now)
  return pause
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
  wakeTimer = $.clock.after(Math.min(until - now, CHECK_MS), () => void check())
}

// Ends the run, its wait included.
async function endRun($: EngineInterface) {
  cancelWake()
  await $.state.set(RUN, null)
  await resetSubagents($)
}

async function wake($: EngineInterface, until: number) {
  const run = await getRun($)
  if (run === null || run.pause === null || run.pause.until !== until) return
  const next = resumed(run)
  await $.state.set(RUN, next)
  await $.prompt.submit({ text: wakeText(run.pause, next) + (await wakeCutOffs($)) })
}

// "your 5-hour usage window is", "your 5-hour and weekly usage windows are": always "usage window", since a bare
// "window" reads as a window on screen.
function windowsText(kinds: WindowKind[]) {
  return `${windowsName(kinds)} ${kinds.length > 1 ? 'are' : 'is'}`
}

// "your 5-hour usage window", "your 5-hour and weekly usage windows"
function windowsName(kinds: WindowKind[]) {
  const names = kinds.map(k => WINDOW_NAME[k]).join(' and ')
  return `your ${names} usage window${kinds.length > 1 ? 's' : ''}`
}

function pausedText(pause: Pause) {
  const [stop, reopens] = pause.windows.length > 1 ? ['their stops', 'they reopen'] : ['its stop', 'it reopens']
  return (
    `Frogger paused this session: ${windowsText(pause.windows)} at ${stop}. Frogger wakes the session by itself ` +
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
  `Frogger woke this session: ${windowsText(pause.windows)} open again, and the run is in ${windowText(run)}. ` +
  `Carry on toward the goal: ${run.goal}`

const TOOLS = [
  {
    name: 'frogger_start',
    description:
      'Starts a Frogger run toward a goal, once the frogger skill has made sure what "done" means. Pass the goal and what done means, and the cap if the user gave one.',
    inputSchema: {
      type: 'object',
      properties: { goal: { type: 'string', description: 'The goal and what counts as done' }, ...CAP_PROPERTIES },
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
      // The last usage window has its own soft stop (hooks/windows.ts): the run ends there instead of pausing.
      const deny = isLastWindow(run) ? await capNotice($, e) : await softStop($, e)
      return deny === undefined ? next(e) : { deny }
    }
    return { deny: 'Frogger has paused this session until the usage window reopens, and wakes it by itself then.' }
  })

  on('tool.call', { tool: TOOL_START }, async ($, e) => {
    const goal = typeof e.goal === 'string' ? e.goal.trim() : ''
    if (goal === '') return { deny: 'frogger_start needs the goal, with what counts as done.' }
    const run = await getRun($)
    if (run !== null) return { result: `Frogger is already on, for: ${run.goal}` }
    const cap = capFrom({ cap: e.cap, capConfirmed: e.capConfirmed })
    if ('deny' in cap) return cap
    await $.state.set(RUN, { goal, pause: null, window: 1, cap: cap.cap })
    await resetSubagents($)
    return { result: `Frogger is on, for up to ${usageWindows(cap.cap)}. Goal: ${goal}` }
  })

  on('tool.call', { tool: TOOL_DONE }, async $ => {
    if ((await getRun($)) === null) return { result: "Frogger isn't on." }
    await endRun($)
    return { result: 'Frogger is off: the run is over.' }
  })

  // In the last usage window the soft stop ends the run (hooks/windows.ts), but not on a turn the user interrupted:
  // they may want to talk, and the next turn that ends by itself ends it. Before that, it pauses.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const run = await getRun($)
    if (run === null || !isLastWindow(run)) {
      await pauseAtSoftStop($).catch(error => $.ui.log(`frogger: ${String(error)}`))
      return result
    }
    const ended = e.isAborted ? undefined : await capEnd($).catch(error => void $.ui.log(`frogger: ${String(error)}`))
    return ended === undefined ? result : { ...result, text: ended }
  })

  on('turn.step', async function* ($, e, next) {
    const stop = await verdict($)
    if (stop === null) return yield* next(e)
    // Off the request's path, as $.prompt.submit is: stop the sub-agents still working, noting them for the wake.
    $.clock.after(0, () => void cutOff($, e.agentId).catch(error => $.ui.log(`frogger: ${String(error)}`)))
    const text = stop.ended ? endedText(stop, stop.ended) : pausedText(stop)
    yield { kind: 'text', index: 0, text }
    yield { kind: 'stop', stopReason: 'end_turn', usage: null }
    // Past the yields a throw would hand the rest of the stream to the model, so a failed cancel is let go: the
    // made-up response already ends the turn.
    if (e.agentId === undefined) await $.turn.abort({ turnId: e.turnId }).catch(() => undefined)
    return { turnId: e.turnId, index: e.index, answer: text, toolUses: [], stopReason: 'end_turn', usage: null }
  })
}
