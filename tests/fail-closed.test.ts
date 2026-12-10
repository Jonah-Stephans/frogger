import type { Engine } from 'claude-code/testing'
import type { SessionRateLimit } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { HOUR, iso, MINUTE, NOW, request, startSession, world, type World } from './world'

// Frogger 6 (dotfiles#99): a gap or a crash never turns into overage, and a reload or a restart keeps the wait.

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
  await startSession($)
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

test("usage that can't be read as the main turn ends pauses the session, so a wake comes 10 minutes later", async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await startSession($)
  await turnOn($, 'ship issue 412')

  w.usageBroken = true
  await $.turn.complete({ turnId: 't1', answer: 'stopping here', durationMs: 1, isAborted: false, reason: 'answer' })
  w.usageBroken = false
  await w.clock.set(NOW + 10 * MINUTE - 1)
  expect(w.submitted).toEqual([])
  await w.clock.set(NOW + 10 * MINUTE)

  expect(w.submitted).toEqual([expect.stringMatching(/check your usage again.*ship issue 412/)])
})

test('a window dropped from the readings after its reset counts as reset', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await startSession($)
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
  await startSession($)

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
  await startSession($)

  const started = await turnOn($)

  expect(started.deny).toMatch(/no 5-hour or weekly usage window/)
})

test("Frogger doesn't start while it can't read the usage, and says so", async ($, on) => {
  const w = world(on)
  w.usageBroken = true
  await startSession($)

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
  await startSession($)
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
  await startSession($)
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
  await startSession($)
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
  await startSession($)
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
  await startSession($)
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
  const w = world(on, { earlierState: { run: { goal: 'ship issue 412', pause: { until, windows: ['five_hour'] } } } })

  await startSession($)
  await w.clock.set(until - 1)
  expect(w.submitted).toEqual([])
  await w.clock.set(until)

  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(/your 5-hour usage window is open again/)
  expect(w.submitted[0]).toContain('ship issue 412')
})

test('a reload that lands after the wake time wakes the session at once', async ($, on) => {
  const until = NOW - MINUTE
  const w = world(on, { earlierState: { run: { goal: 'ship issue 412', pause: { until, windows: ['seven_day'] } } } })

  await startSession($)
  await w.clock.settle()

  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(/your weekly usage window is open again/)
})

test('a paused run outlives a restart of the session (the Desktop app restarting), and wakes on time', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await startSession($)
  await turnOn($, 'ship issue 412')
  const reset = NOW + 2 * HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')

  // The process restarts: the session's state is gone, and the session starts again under the same id.
  w.forgetState()
  await startSession($)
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
  await startSession($)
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
  await startSession($)
  await w.clock.set(NOW + 2 * HOUR)
  const response = await request($, 't2')

  expect(w.submitted).toEqual([])
  expect(response.answer).toBe('working')
})

test("a run another session saved doesn't start Frogger in this one", async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  w.sessionId = 'session-2'
  await startSession($)
  await turnOn($, 'not ours')
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')

  // A new process for a different session, while the other session's run is still paused.
  w.forgetState()
  w.sessionId = 's1'
  await startSession($)
  await w.clock.set(NOW + 2 * HOUR)
  const response = await request($, 't2')

  expect(w.submitted).toEqual([])
  expect(response.answer).toBe('working')
})

// Closing a session keeps its run for a resume, but only for 6 hours past the later of the pause's planned wake and
// the session's close.

const close = ($: Engine, sessionId = 's1') =>
  $.session.end({ reason: 'prompt_input_exit', sessionId, resume: { id: sessionId } })

// The run pauses until the 5-hour usage window reopens (its wake at `reset` + 5 minutes), and the session closes.
async function pausedAndClosed($: Engine, w: World, reset: number) {
  w.readings = SUBSCRIPTION
  await startSession($)
  await turnOn($, 'ship issue 412')
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')
  await close($)
  w.forgetState()
}

test('a paused session reopened within 6 hours of its planned wake takes the run back and wakes', async ($, on) => {
  const w = world(on)
  const reset = NOW + 2 * HOUR
  await pausedAndClosed($, w, reset)

  await w.clock.set(reset + 5 * MINUTE + 5 * HOUR)
  w.readings = [{ kind: 'five_hour', percentUsed: 3, resetsAt: iso(reset + 5 * HOUR) }]
  await startSession($)
  await w.clock.settle()

  expect(w.submitted).toEqual([expect.stringMatching(/your 5-hour usage window is open again.*ship issue 412/)])
})

test('a paused session reopened more than 6 hours after its planned wake ends the run: no wake, nothing kept', async ($, on) => {
  const w = world(on)
  const reset = NOW + 2 * HOUR
  await pausedAndClosed($, w, reset)

  await w.clock.set(reset + 5 * MINUTE + 6 * HOUR + MINUTE)
  await startSession($)
  await w.clock.settle()
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(reset + 10 * HOUR) }]
  const response = await request($, 't2')

  expect(w.submitted).toEqual([])
  expect(response.answer).toBe('working')
  expect(w.stored().filter(k => k.includes('s1'))).toEqual([])
  w.forgetState()
  await startSession($)
  expect((await request($, 't3')).answer).toBe('working')
})

test('a working run counts its 6 hours from when the session closed', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await startSession($)
  await turnOn($, 'ship issue 412')
  await w.clock.set(NOW + 5 * HOUR)
  await close($)
  w.forgetState()

  await w.clock.set(NOW + 10 * HOUR)
  await startSession($)
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + 12 * HOUR) }]

  expect((await request($, 't1')).answer).toMatch(/Frogger paused this session/)
})

test('a working run closed and reopened 7 hours later is ended', async ($, on) => {
  const w = world(on)
  w.readings = SUBSCRIPTION
  await startSession($)
  await turnOn($, 'ship issue 412')
  await close($)
  w.forgetState()

  await w.clock.set(NOW + 7 * HOUR)
  await startSession($)
  await w.clock.settle()
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + 9 * HOUR) }]

  expect((await request($, 't1')).answer).toBe('working')
  expect(w.submitted).toEqual([])
})

test("a session that starts clears another session's saved run once it is past the 6 hours", async ($, on) => {
  const w = world(on)
  w.sessionId = 'other'
  w.readings = SUBSCRIPTION
  await startSession($)
  await turnOn($, 'not ours')
  await close($, 'other')

  w.forgetState()
  w.sessionId = 's1'
  await w.clock.set(NOW + 5 * HOUR)
  await startSession($)
  expect(w.stored().filter(k => k.includes('other'))).toHaveLength(1)

  w.forgetState()
  await w.clock.set(NOW + 7 * HOUR)
  await startSession($)
  expect(w.stored().filter(k => k.includes('other'))).toEqual([])
})
