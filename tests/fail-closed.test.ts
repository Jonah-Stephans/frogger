import type { Engine, MockClock } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// Frogger 6 (dotfiles#99): a gap or a crash never turns into overage, and a reload or a restart keeps the wait.

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const SESSION = 'session-1'

const iso = (ms: number) => new Date(ms).toISOString()

// Stands for the engine and the model beneath the mod, with the failures these tests switch on: `usageBroken`
// (Claude Code can't read the account's usage), `envBroken` and `clockBroken` (a `$` call the guards make
// fails, so the guard throws). `requests` are the requests that reached the model, `aborted` the turns the mod
// cancelled, `submitted` the prompts it sent, `ran` the tool calls that ran. `forgetState()` stands for a new
// process: the session's state reads empty until the mod writes it again; the store keeps what it held, and
// `sessionId` says which session the process runs.
function world(
  on: On,
  options: { env?: Record<string, string>; store?: Record<string, unknown>; state?: Record<string, unknown> } = {},
) {
  const env = options.env ?? {}
  const store = new Map(Object.entries(options.store ?? {}))
  // What an earlier load of the mod left in the session's state, read until the mod writes the value again.
  const earlier = new Map(Object.entries(options.state ?? {}))
  const w = {
    readings: [] as SessionRateLimit[],
    usageBroken: false,
    envBroken: false,
    clockBroken: false,
    requests: [] as string[],
    aborted: [] as string[],
    submitted: [] as string[],
    ran: [] as string[],
    sessionId: SESSION,
    isStateForgotten: false,
    forgetState() {
      w.isStateForgotten = true
    },
    clock: undefined as unknown as MockClock,
  }
  // mock.clock answers `$.clock`; its `clock.now` answer is wrapped so a test can make it fail.
  const onWithBreakableClock = ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.now') return (on as (...a: unknown[]) => unknown)(event, ...rest)
    const hook = rest[rest.length - 1] as (...a: unknown[]) => unknown
    const wrapped = (...a: unknown[]) => (w.clockBroken ? { deny: 'the clock is broken' } : hook(...a))
    return (on as (...a: unknown[]) => unknown)(event, ...rest.slice(0, -1), wrapped)
  }) as On
  w.clock = mock.clock(onWithBreakableClock, { now: NOW })
  on('env.get', (_, e) => (w.envBroken ? { deny: 'the environment is broken' } : { value: env[e.name] }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('state.get', (_, e, next) => {
    if (w.isStateForgotten) return { value: { value: undefined, version: 0 } }
    if (earlier.has(e.key)) return { value: { value: earlier.get(e.key), version: 1 } }
    return next(e)
  })
  on('state.set', (_, e, next) => {
    w.isStateForgotten = false
    earlier.delete(e.key)
    return next(e)
  })
  on('session.id', () => ({ value: w.sessionId }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__frogger__${e.name}` } }))
  on('command.run', () => ({ text: '' }))
  on('ui.log', () => ({ value: undefined }))
  on('session.usage', () =>
    w.usageBroken
      ? { deny: 'usage is unreadable' }
      : { value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: w.readings } },
  )
  on('turn.abort', (_, e) => {
    w.aborted.push(e.turnId)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    w.submitted.push(e.text)
    return { text: e.text }
  })
  on('tool.call', (_, e) => {
    w.ran.push(e.tool)
    return { result: 'ran' }
  })
  on('turn.step', async function* (_, e) {
    w.requests.push(e.turnId)
    yield { kind: 'text', index: 0, text: 'working' }
    return { turnId: e.turnId, index: e.index, answer: 'working', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  return w
}

// One model request of a turn, as the engine sends it; resolves to the response the chain settled on.
async function request($: Engine, turnId: string) {
  const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  for (;;) {
    const item = await stream.next()
    if (item.done) return item.value
  }
}

async function start($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

// The agent, following the skill, turns Frogger on once "done" is clear.
const turnOn = ($: Engine, goal = 'ship issue 412: done when its PR is open') =>
  $.tool.call({ tool: 'mcp__frogger__frogger_start', goal })

const SUBSCRIPTION: SessionRateLimit[] = [
  { kind: 'five_hour', percentUsed: 20, resetsAt: iso(NOW + 3 * HOUR) },
  { kind: 'seven_day', percentUsed: 40, resetsAt: iso(NOW + 72 * HOUR) },
]

test('an error reading usage counts as over the hard stop, and Frogger looks again 10 minutes later', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await start($)
  await turnOn($)

  w.usageBroken = true
  const refused = await request($, 't1')

  expect(w.requests).toEqual([])
  expect(w.aborted).toEqual(['t1'])
  expect(refused.answer).toMatch(/couldn't check your usage/)

  w.usageBroken = false
  await w.clock.set(NOW + 10 * MINUTE - 1)
  expect(w.submitted).toEqual([])
  await w.clock.set(NOW + 10 * MINUTE)
  expect(w.submitted).toHaveLength(1)
  const response = await request($, 't2')
  expect(response.answer).toBe('working')
})

test('a window dropped from the readings after its reset counts as reset', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await start($)
  await turnOn($)
  const reset = NOW + HOUR
  w.readings = [
    { kind: 'five_hour', percentUsed: 97, resetsAt: iso(reset) },
    { kind: 'seven_day', percentUsed: 50, resetsAt: iso(NOW + 72 * HOUR) },
  ]
  await request($, 't1')

  await w.clock.set(reset + 5 * MINUTE)
  w.readings = [{ kind: 'seven_day', percentUsed: 50, resetsAt: iso(NOW + 72 * HOUR) }]
  const response = await request($, 't2')

  expect(response.answer).toBe('working')
  expect(w.requests).toEqual(['t2'])
})

test('an account with no 5-hour or weekly usage window (an API key) cannot start Frogger, and is told why', async ($, on) => {
  const w = world(on)
  w.readings = []
  await start($)

  const started = await turnOn($)
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + HOUR) }]
  const response = await request($, 't1')

  expect(started.deny).toMatch(/no 5-hour or weekly usage window/)
  expect(started.deny).toMatch(/API key/)
  expect(response.answer).toBe('working')
  expect(w.aborted).toEqual([])
})

test("a gateway account that reports only a spend limit cannot start Frogger either", async ($, on) => {
  const w = world(on)
  w.readings = [{ kind: 'spend_limit', percentUsed: 30 }]
  await start($)

  const started = await turnOn($)

  expect(started.deny).toMatch(/no 5-hour or weekly usage window/)
})

test("Frogger doesn't start while it can't read the usage, and says so", async ($, on) => {
  const w = world(on)
  w.usageBroken = true
  await start($)

  const started = await turnOn($)
  w.usageBroken = false
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + HOUR) }]
  const response = await request($, 't1')

  expect(started.deny).toMatch(/couldn't read your usage/)
  expect(response.answer).toBe('working')
})

test('a wake into a usage window another session already used pauses again on the first reply, as the same usage window', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await start($)
  await turnOn($, 'ship issue 412')
  const reset = NOW + HOUR
  const nextReset = reset + 5 * HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')

  // The wake: the readings are still the old window's, whose reset has passed, so the first request goes out.
  await w.clock.set(reset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(1)
  const first = await request($, 't2')
  expect(first.answer).toBe('working')

  // Its reply reports the new window, already used up by another session.
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(nextReset) }]
  const refused = await request($, 't2')

  expect(w.requests).toEqual(['t2'])
  expect(w.aborted).toEqual(['t1', 't2'])
  expect(refused.answer).toMatch(/your 5-hour usage window was already at its stop when it reopened/)
  expect(refused.answer).toMatch(/same usage window/)

  await w.clock.set(nextReset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(2)
  expect(w.submitted[1]).toMatch(/your 5-hour usage window is open again/)
})

test('after a wake that gets work done, the next stop is a new usage window', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await start($)
  await turnOn($)
  const reset = NOW + HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')

  await w.clock.set(reset + 5 * MINUTE)
  w.readings = [{ kind: 'five_hour', percentUsed: 3, resetsAt: iso(reset + 5 * HOUR) }]
  await request($, 't2')
  await request($, 't2')
  w.readings = [{ kind: 'five_hour', percentUsed: 95, resetsAt: iso(reset + 5 * HOUR) }]
  const refused = await request($, 't2')

  expect(refused.answer).toMatch(/Frogger paused this session: your 5-hour usage window is at its stop/)
  expect(refused.answer).not.toMatch(/same usage window/)
})

test('a model-request guard that throws refuses the request, and Frogger looks again 10 minutes later', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await start($)
  await turnOn($)

  w.envBroken = true
  const refused = await request($, 't1')

  expect(w.requests).toEqual([])
  expect(w.aborted).toEqual(['t1'])
  expect(refused.answer).toMatch(/Frogger paused this session/)

  w.envBroken = false
  await w.clock.set(NOW + 10 * MINUTE)
  expect(w.submitted).toHaveLength(1)
  expect((await request($, 't2')).answer).toBe('working')
})

test('a tool-call guard that throws while paused refuses the call', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await start($)
  await turnOn($)
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')

  w.clockBroken = true
  const call = await $.tool.call({ tool: 'Bash', command: 'sleep 3600' })

  expect(call.deny).toMatch(/Frogger/)
  expect(w.ran).toEqual([])
})

test('while Frogger is off, guards whose calls fail change nothing', async ($, on) => {
  const w = world(on)
  await start($)
  w.usageBroken = true
  w.envBroken = true
  w.clockBroken = true

  const response = await request($, 't1')
  const call = await $.tool.call({ tool: 'Bash', command: 'ls' })

  expect(response.answer).toBe('working')
  expect(w.requests).toEqual(['t1'])
  expect(call.deny).toBeUndefined()
  expect(w.ran).toEqual(['Bash'])
})

test('a reload during a pause re-arms the wake from the saved run, and it still comes on time', async ($, on) => {
  const until = NOW + 2 * HOUR
  const w = world(on, { state: { run: { goal: 'ship issue 412', pause: { until, windows: ['five_hour'] } } } })

  await start($)
  await w.clock.set(until - 1)
  expect(w.submitted).toEqual([])
  await w.clock.set(until)

  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(/your 5-hour usage window is open again/)
  expect(w.submitted[0]).toContain('ship issue 412')
})

test('a reload that lands after the wake time wakes the session at once', async ($, on) => {
  const until = NOW - MINUTE
  const w = world(on, { state: { run: { goal: 'ship issue 412', pause: { until, windows: ['seven_day'] } } } })

  await start($)
  await w.clock.settle()

  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(/your weekly usage window is open again/)
})

test('a paused run outlives a restart of the session (the Desktop app restarting), and wakes on time', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await start($)
  await turnOn($, 'ship issue 412')
  const reset = NOW + 2 * HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')

  // The process restarts: the session's state is gone, and the session starts again under the same id.
  w.forgetState()
  await start($)
  await w.clock.set(reset + 5 * MINUTE)

  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(/your 5-hour usage window is open again/)
  expect(w.submitted[0]).toContain('ship issue 412')
  w.readings = [{ kind: 'five_hour', percentUsed: 98, resetsAt: iso(reset + 5 * HOUR) }]
  expect((await request($, 't2')).answer).toMatch(/Frogger paused this session/)
})

test('a run ended before a restart stays ended after it', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await start($)
  await turnOn($)
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')
  await $.command.run({
    command: 'frogger:frogger',
    args: 'off',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })

  w.forgetState()
  await start($)
  await w.clock.set(NOW + 2 * HOUR)
  const response = await request($, 't2')

  expect(w.submitted).toEqual([])
  expect(response.answer).toBe('working')
})

test("a run another session saved doesn't start Frogger in this one", async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  w.sessionId = 'session-2'
  await start($)
  await turnOn($, 'not ours')
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')

  // A new process for a different session, while the other session's run is still paused.
  w.forgetState()
  w.sessionId = SESSION
  await start($)
  await w.clock.set(NOW + 2 * HOUR)
  const response = await request($, 't2')

  expect(w.submitted).toEqual([])
  expect(response.answer).toBe('working')
})
