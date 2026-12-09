import type { Engine, MockClock } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE

// The plugin's skill is its slash command: `/frogger` runs it under this name.
const SKILL = 'frogger:frogger'

// What the engine stamps on a command Jonah types.
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as const

const iso = (ms: number) => new Date(ms).toISOString()

// Stands for the engine and the model beneath the mod. `readings` is the account's usage as the last API
// response reported it; the rest records what the mod did: requests that reached the model, turns it
// cancelled and prompts it submitted. `env` is the process environment.
function world(on: On, env: Record<string, string> = {}) {
  const w = {
    readings: [{ kind: 'five_hour', percentUsed: 0 }, { kind: 'seven_day', percentUsed: 0 }] as SessionRateLimit[],
    requests: [] as string[],
    aborted: [] as string[],
    submitted: [] as string[],
    // Commands that reached the engine beneath the mod (the skill loading), and tools it registered.
    commands: [] as { command: string; args: string }[],
    tools: [] as string[],
    refuseTools: [] as string[],
  }
  mock.env(on, env)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => {
    if (w.refuseTools.includes(e.name)) throw new Error(`refused ${e.name}`)
    w.tools.push(e.name)
    return { value: { tool: `mcp__frogger__${e.name}` } }
  })
  on('command.run', (_, e) => {
    w.commands.push({ command: e.command, args: e.args })
    return { text: '' }
  })
  on('ui.log', () => ({ value: undefined }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: w.readings } }))
  on('turn.abort', (_, e) => {
    w.aborted.push(e.turnId)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    w.submitted.push(e.text)
    return { text: e.text }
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

test('while Frogger is off, a request past the hard stop goes to the model and nothing else happens', async ($, on) => {
  const w = world(on)
  mock.clock(on, { now: NOW })
  w.readings = [
    { kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + HOUR) },
    { kind: 'seven_day', percentUsed: 99.5, resetsAt: iso(NOW + 24 * HOUR) },
  ]
  await start($)

  const response = await request($, 't1')

  expect(response.answer).toBe('working')
  expect(w.requests).toEqual(['t1'])
  expect(w.aborted).toEqual([])
  expect(w.submitted).toEqual([])
})

// Jonah types `/frogger <goal>`; the agent, following the skill, starts the run once "done" is clear.
async function turnOn($: Engine, clock: MockClock, goal = 'ship issue 412: done when its PR is open and CI is green') {
  const ran = await $.command.run({ command: SKILL, args: goal, ...TYPED })
  await clock.settle()
  const started = await $.tool.call({ tool: 'mcp__frogger__frogger_start', goal })
  return { ran, started }
}

test('/frogger loads the skill with the goal, and the agent turns Frogger on', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)

  const { started } = await turnOn($, clock, 'ship issue 412')

  expect(w.commands).toEqual([{ command: SKILL, args: 'ship issue 412' }])
  expect(w.tools).toEqual(['frogger_start', 'frogger_done'])
  expect(started).toMatchObject({ result: expect.stringContaining('Frogger is on') })
})

test('a refused tool registration does not stop the other from registering', async ($, on) => {
  const w = world(on)
  mock.clock(on, { now: NOW })
  w.refuseTools = ['frogger_start']
  await start($)

  expect(w.tools).toEqual(['frogger_done'])
})

test('at the 5-hour hard stop the model request is refused and the turn is cancelled', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  w.readings = [{ kind: 'five_hour', percentUsed: 94.9, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')
  expect(w.requests).toEqual(['t1'])

  w.readings = [{ kind: 'five_hour', percentUsed: 95, resetsAt: iso(NOW + HOUR) }]
  const refused = await request($, 't1')

  expect(w.requests).toEqual(['t1'])
  expect(refused.answer).toMatch(/Frogger paused this session/)
  expect(w.aborted).toEqual(['t1'])
})

test('after a 5-hour stop the session wakes by itself at the reset plus 5 minutes', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock, 'ship issue 412')
  const reset = NOW + 2 * HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')
  const before = w.submitted.length

  await clock.set(reset + 5 * MINUTE - 1)
  expect(w.submitted).toHaveLength(before)

  await clock.set(reset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(before + 1)
  const wake = w.submitted[before]
  expect(wake).toMatch(/your 5-hour usage window is open again/)
  expect(wake).toContain('ship issue 412')
})

test('a weekly stop waits for the weekly reset, not the 5-hour one', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)
  const fiveHourReset = NOW + 2 * HOUR
  const weeklyReset = NOW + 3 * 24 * HOUR
  w.readings = [
    { kind: 'five_hour', percentUsed: 40, resetsAt: iso(fiveHourReset) },
    { kind: 'seven_day', percentUsed: 98, resetsAt: iso(weeklyReset) },
  ]
  const refused = await request($, 't1')
  expect(refused.answer).toMatch(/your weekly usage window is at its stop/)
  const before = w.submitted.length

  await clock.set(fiveHourReset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(before)

  await clock.set(weeklyReset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(before + 1)
  expect(w.submitted[before]).toMatch(/your weekly usage window is open again/)
})

test('with both windows over their stops the wait runs to the later reset', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)
  const fiveHourReset = NOW + 4 * HOUR
  const weeklyReset = NOW + HOUR
  w.readings = [
    { kind: 'five_hour', percentUsed: 97, resetsAt: iso(fiveHourReset) },
    { kind: 'seven_day', percentUsed: 99, resetsAt: iso(weeklyReset) },
  ]
  await request($, 't1')
  const before = w.submitted.length

  await clock.set(weeklyReset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(before)

  await clock.set(fiveHourReset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(before + 1)
  expect(w.submitted[before]).toMatch(/your 5-hour and weekly usage windows are open again/)
})

test('a window dropped from the readings after its reset lets the first turn after the wake through', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)
  const reset = NOW + HOUR
  w.readings = [
    { kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) },
    { kind: 'seven_day', percentUsed: 60, resetsAt: iso(NOW + 48 * HOUR) },
  ]
  await request($, 't1')

  await clock.set(reset + 5 * MINUTE)
  w.readings = [{ kind: 'seven_day', percentUsed: 60, resetsAt: iso(NOW + 48 * HOUR) }]
  const response = await request($, 't2')

  expect(response.answer).toBe('working')
  expect(w.requests).toEqual(['t2'])
})

test('a stale reading whose reset has passed counts as reset too', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)
  const reset = NOW + HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')

  await clock.set(reset + 5 * MINUTE)
  const response = await request($, 't2')

  expect(response.answer).toBe('working')
})

test('a message typed into a paused session is refused, and the wake still comes at its time', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)
  const reset = NOW + 2 * HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')
  const before = w.submitted.length

  await clock.set(NOW + HOUR)
  w.readings = [{ kind: 'five_hour', percentUsed: 12, resetsAt: iso(NOW + 6 * HOUR) }]
  const typed = await request($, 't2')

  expect(typed.answer).toMatch(/Frogger paused this session/)
  expect(w.requests).toEqual([])
  expect(w.aborted).toEqual(['t1', 't2'])

  await clock.set(reset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(before + 1)
  expect(w.submitted[before]).toMatch(/open again/)
})

test('while paused the agent can run no tool, so it cannot set a wake time of its own', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  on('tool.call', () => ({ result: 'scheduled' }))
  await start($)
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')

  const scheduled = await $.tool.call({ tool: 'ScheduleWakeup', delaySeconds: 60, reason: 'resume', prompt: 'go' })
  const slept = await $.tool.call({ tool: 'Bash', command: 'sleep 3600' })

  expect(scheduled.deny).toMatch(/Frogger has paused this session/)
  expect(slept.deny).toMatch(/Frogger has paused this session/)
})

test('frogger_done ends the run: requests past the stop go to the model again', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  const done = await $.tool.call({ tool: 'mcp__frogger__frogger_done' })
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + HOUR) }]
  const response = await request($, 't1')

  expect(done).toMatchObject({ result: expect.stringContaining('Frogger is off') })
  expect(response.answer).toBe('working')
  expect(w.aborted).toEqual([])
})

test('/frogger off ends a paused run: no wake comes, and requests go to the model', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)
  const reset = NOW + HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')
  const before = w.submitted.length

  const off = await $.command.run({ command: SKILL, args: 'off', ...TYPED })
  const response = await request($, 't2')
  await clock.set(reset + HOUR)

  expect(off.text).toMatch(/Frogger is off/)
  expect(w.commands.filter(c => c.args === 'off')).toEqual([])
  expect(response.answer).toBe('working')
  expect(w.submitted).toHaveLength(before)
})

test('/frogger off with no run on says so and does nothing', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)

  const off = await $.command.run({ command: SKILL, args: 'off', ...TYPED })
  await clock.settle()

  expect(off.text).toMatch(/Frogger isn't on/)
  expect(w.commands).toEqual([])
  expect(w.requests).toEqual([])
})

test('FROGGER_TEST_THRESHOLDS moves the hard stops, for a hand run', async ($, on) => {
  const w = world(on, { FROGGER_TEST_THRESHOLDS: '30,1000' })
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  w.readings = [
    { kind: 'five_hour', percentUsed: 29, resetsAt: iso(NOW + HOUR) },
    { kind: 'seven_day', percentUsed: 120, resetsAt: iso(NOW + 48 * HOUR) },
  ]
  await request($, 't1')
  w.readings = [
    { kind: 'five_hour', percentUsed: 30, resetsAt: iso(NOW + HOUR) },
    { kind: 'seven_day', percentUsed: 120, resetsAt: iso(NOW + 48 * HOUR) },
  ]
  const refused = await request($, 't2')

  expect(w.requests).toEqual(['t1'])
  expect(refused.answer).toMatch(/your 5-hour usage window is at its stop/)
})

test('FROGGER_TEST_FORCE_STOP stops the first request of a run once, as if the 5-hour reset were that far off', async ($, on) => {
  const w = world(on, { FROGGER_TEST_FORCE_STOP: '60' })
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 0, resetsAt: iso(NOW + 4 * HOUR) }]
  const before = w.submitted.length

  const firstAt = NOW + 10 * MINUTE
  await clock.set(firstAt)
  const refused = await request($, 't1')
  expect(refused.answer).toMatch(/your 5-hour usage window is at its stop/)
  expect(w.requests).toEqual([])
  expect(w.aborted).toEqual(['t1'])

  await clock.set(firstAt + 60_000 + 5 * MINUTE - 1)
  expect(w.submitted).toHaveLength(before)
  await clock.set(firstAt + 60_000 + 5 * MINUTE)
  expect(w.submitted).toHaveLength(before + 1)
  expect(w.submitted[before]).toMatch(/your 5-hour usage window is open again/)

  await request($, 't2')
  await request($, 't3')
  expect(w.requests).toEqual(['t2', 't3'])
})
