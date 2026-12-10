import type { Engine, MockClock } from 'claude-code/testing'
import type { AgentInfo, SessionRateLimit } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { DAY, HOUR, iso, MINUTE, NOW, request, SKILL, START, toldWith, TYPED, world, type World } from './world'

// Frogger 5 (dotfiles#98): a run's usage windows, its cap, and sessions sharing one account.

// Jonah types `/frogger <goal>`; the agent, following the skill, starts the run with what it agreed with him.
async function turnOn($: Engine, clock: MockClock, input: Record<string, unknown> = {}) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: SKILL, args: 'ship issue 412', ...TYPED })
  await clock.settle()
  return $.tool.call({ tool: START, goal: 'ship issue 412: done when its PR is open', ...input })
}

// The session works in a usage window (two requests, so the first reply's numbers are in) until, at `at`, the
// account reaches the hard stop on `kind`, whose window resets at `reset`; returns the refusal.
async function stopAt($: Engine, w: World, clock: MockClock, at: number, kind: 'five_hour' | 'seven_day', reset: number, turnId: string) {
  w.readings = [{ kind, percentUsed: 50, resetsAt: iso(reset) }]
  await request($, `${turnId}-work-1`)
  await request($, `${turnId}-work-2`)
  await clock.set(at)
  w.readings = [{ kind, percentUsed: 99, resetsAt: iso(reset) }]
  return request($, turnId)
}

test('each pause and wake moves the run to its next usage window, the weekly wait counting as one', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)

  const firstReset = NOW + 2 * HOUR
  await stopAt($, w, clock, NOW + HOUR, 'five_hour', firstReset, 't1')
  await clock.set(firstReset + 5 * MINUTE)
  expect(w.submitted.at(-1)).toMatch(/usage window 2 of 3/)

  const weeklyReset = firstReset + 3 * DAY
  await stopAt($, w, clock, firstReset + HOUR, 'seven_day', weeklyReset, 't2')
  await clock.set(weeklyReset + 5 * MINUTE)
  expect(w.submitted.at(-1)).toMatch(/your weekly usage window is open again/)
  expect(w.submitted.at(-1)).toMatch(/usage window 3 of 3/)
})

test('a stop in the last usage window ends the run: no wake comes, and Frogger guards nothing after', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)
  let at = NOW
  for (const turnId of ['t1', 't2']) {
    const reset = at + 2 * HOUR
    await stopAt($, w, clock, at + HOUR, 'five_hour', reset, turnId)
    at = reset + 5 * MINUTE
    await clock.set(at)
  }
  expect(w.submitted.at(-1)).toMatch(/usage window 3 of 3/)
  const wakes = w.submitted.length

  const lastReset = at + 2 * HOUR
  const refused = await stopAt($, w, clock, at + HOUR, 'five_hour', lastReset, 't3')

  expect(refused.answer).toMatch(/Frogger ended the run/)
  expect(refused.answer).toMatch(/3 usage windows/)
  expect(w.aborted).toEqual(['t1', 't2', 't3'])
  await clock.set(lastReset + DAY)
  expect(w.submitted).toHaveLength(wakes)
  w.requests = []
  await request($, 't4')
  expect(w.requests).toEqual(['t4'])
})

test('a run started with a cap of 2 ends at the stop in its second usage window', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  const started = await turnOn($, clock, { cap: 2 })
  expect(started).toMatchObject({ result: expect.stringContaining('up to 2 usage windows') })

  const reset = NOW + 2 * HOUR
  await stopAt($, w, clock, NOW + HOUR, 'five_hour', reset, 't1')
  await clock.set(reset + 5 * MINUTE)
  expect(w.submitted.at(-1)).toMatch(/usage window 2 of 2/)

  const refused = await stopAt($, w, clock, reset + HOUR, 'five_hour', reset + 6 * HOUR, 't2')
  expect(refused.answer).toMatch(/Frogger ended the run.*2 usage windows/)
})

test('a cap above 3 is refused until the user has confirmed it, and Frogger stays off meanwhile', async ($, on) => {
  const w = world(on)
  const clock = w.clock

  const asked = await turnOn($, clock, { cap: 30 })
  expect(asked.deny).toMatch(/30 usage windows/)
  expect(asked.deny).toMatch(/repeat/i)
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')
  expect(w.requests).toEqual(['t1'])

  const started = await $.tool.call({ tool: START, goal: 'ship issue 412', cap: 8, capConfirmed: true })
  expect(started).toMatchObject({ result: expect.stringContaining('up to 8 usage windows') })
  const reset = NOW + 2 * HOUR
  await stopAt($, w, clock, NOW + HOUR, 'five_hour', reset, 't2')
  await clock.set(reset + 5 * MINUTE)
  expect(w.submitted.at(-1)).toMatch(/usage window 2 of 8/)
})

test('a cap that is not a whole number of at least 1 is refused', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  for (const cap of [0, 2.5, -1, 'three']) {
    const refused = await turnOn($, clock, { cap })
    expect(refused.deny).toMatch(/whole number/)
  }
})

test('without a cap the run has 3 usage windows', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  const started = await turnOn($, clock)
  expect(started).toMatchObject({ result: expect.stringContaining('up to 3 usage windows') })
})

// The main agent's turn ends with `answer`; resolves to the text shown for it.
async function turnEnds($: Engine, turnId: string, agentId?: string) {
  return $.turn.complete({ turnId, answer: 'done for now', durationMs: 1, isAborted: false, reason: 'answer', ...(agentId ? { agentId } : {}) })
}

test('at the soft stop of the last usage window the agent is told once to report, beside a tool result, and the run ends with its turn', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock, { cap: 1 })
  const reset = NOW + 3 * HOUR

  w.readings = [{ kind: 'five_hour', percentUsed: 89.9, resetsAt: iso(reset) }]
  expect(await $.tool.call({ tool: 'Bash', command: 'npm test' })).toMatchObject({ result: 'ran' })

  w.readings = [{ kind: 'five_hour', percentUsed: 90, resetsAt: iso(reset) }]
  const told = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(told).toMatchObject({ result: 'ran' })
  expect(toldWith(told)).toMatch(/last usage window \(1 of 1\)/)
  expect(toldWith(told)).toMatch(/Start no new work/)
  expect(toldWith(told)).toMatch(/where things stand/)
  const after = await $.tool.call({ tool: 'Read', file_path: '/notes.md' })
  expect(after).toMatchObject({ result: 'ran' })
  expect(toldWith(after)).toBeUndefined()

  const shown = await turnEnds($, 't1')
  await clock.settle()
  expect(shown.text).toMatch(/Frogger ended the run/)
  expect(w.submitted).toEqual([])

  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(reset) }]
  await request($, 't2')
  expect(w.requests).toEqual(['t2'])
  await clock.set(reset + HOUR)
  expect(w.submitted).toEqual([])
})

test('the weekly soft stop counts in the last usage window too, and a sub-agent is let finish', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock, { cap: 1 })
  w.readings = [{ kind: 'seven_day', percentUsed: 95, resetsAt: iso(NOW + 2 * DAY) }]

  expect(await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'a1' })).toMatchObject({ result: 'ran' })
  await turnEnds($, 's1', 'a1')
  const told = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  expect(toldWith(told)).toMatch(/last usage window/)
})

test('a last usage window that reaches its soft stop with no tool call left still ends the run, and the agent is asked to report', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock, { cap: 1 })
  w.readings = [{ kind: 'five_hour', percentUsed: 92, resetsAt: iso(NOW + HOUR) }]

  const shown = await turnEnds($, 't1')
  await clock.settle()

  expect(shown.text).toMatch(/Frogger ended the run/)
  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(/where things stand/)
  expect(w.submitted[0]).toContain('ship issue 412')
  expect(await $.tool.call({ tool: 'Bash', command: 'git status' })).toMatchObject({ result: 'ran' })
})

test('before the last usage window, a turn that ends at the soft stop leaves the run on', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock, { cap: 2 })
  w.readings = [{ kind: 'five_hour', percentUsed: 92, resetsAt: iso(NOW + HOUR) }]

  const shown = await turnEnds($, 't1')
  await clock.settle()

  expect(shown.text).toBe('done for now')
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(NOW + HOUR) }]
  const refused = await request($, 't2')
  expect(refused.answer).toMatch(/Frogger paused this session/)
})

// Two Frogger sessions on one account. The harness runs one session per test, so the sessions take turns in one
// world: each starts as a new process would (its state empty, the store as the last one left it), under its own id.
async function asSession(w: World, sessionId: string) {
  w.forgetState()
  w.sessionId = sessionId
}

// Another Frogger session, with a run on, makes a model request on `readings`; then this session's process starts.
async function otherSessionSees($: Engine, w: World, readings: SessionRateLimit[]) {
  await asSession(w, 'other')
  await turnOn($, w.clock)
  w.readings = readings
  await request($, 'other-1')
  await asSession(w, 's1')
}

test('two sessions pause on the same reading: one whose own reading is older pauses on the other\'s, and they wake together', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  const reset = NOW + 2 * HOUR
  await otherSessionSees($, w, [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }])
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 80, resetsAt: iso(reset) }]

  const refused = await request($, 't1')

  expect(refused.answer).toMatch(/Frogger paused this session/)
  expect(w.requests).toEqual([])
  await clock.set(reset + 5 * MINUTE - 1)
  expect(w.submitted).toEqual([])
  await clock.set(reset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(1)
})

test('a reading another session saw in a usage window that has since reset holds nothing up', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await otherSessionSees($, w, [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(NOW + MINUTE) }])
  await clock.set(NOW + 2 * MINUTE)
  await turnOn($, clock)
  w.readings = [{ kind: 'seven_day', percentUsed: 30, resetsAt: iso(NOW + 3 * DAY) }]

  const response = await request($, 't1')

  expect(response.answer).toBe('working')
})

test('a lower reading another session saw does not lift this session\'s stop', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  const reset = NOW + HOUR
  await otherSessionSees($, w, [{ kind: 'five_hour', percentUsed: 70, resetsAt: iso(reset) }])
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]

  const refused = await request($, 't1')

  expect(refused.answer).toMatch(/Frogger paused this session/)
})

test('while Frogger is off a session reads nothing other sessions kept, and keeps nothing for them', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  const reset = NOW + HOUR
  await otherSessionSees($, w, [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(reset) }])

  // This session, with Frogger off, sees a newer usage window than the other session did.
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  w.readings = [{ kind: 'five_hour', percentUsed: 10, resetsAt: iso(reset + 5 * HOUR) }]
  const response = await request($, 't1')
  expect(response.answer).toBe('working')

  // A third session, its own reading older: had the session with Frogger off kept its newer one, this would go.
  await asSession(w, 'third')
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 80, resetsAt: iso(reset) }]
  const third = await request($, 't2')
  expect(third.answer).toMatch(/Frogger paused this session/)
})

test('a turn the user interrupts at the last usage window\'s soft stop leaves the run on until a turn ends by itself', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock, { cap: 1 })
  w.readings = [{ kind: 'five_hour', percentUsed: 92, resetsAt: iso(NOW + HOUR) }]

  const interrupted = await $.turn.complete({ turnId: 't1', answer: 'half', durationMs: 1, isAborted: true, reason: 'aborted' })
  await clock.settle()
  expect(interrupted.text).toBe('half')
  expect(w.submitted).toEqual([])

  const shown = await turnEnds($, 't2')
  expect(shown.text).toMatch(/Frogger ended the run/)
})

test("usage that can't be read as a turn ends in the last usage window pauses the session rather than ending the run, and a wake comes", async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock, { cap: 1 })

  w.usageBroken = true
  const shown = await turnEnds($, 't1')
  await clock.settle()
  w.usageBroken = false
  await clock.set(NOW + 10 * MINUTE)

  expect(shown.text).toBe('done for now')
  expect(w.submitted).toEqual([expect.stringMatching(/check your usage again/)])
  w.readings = [{ kind: 'five_hour', percentUsed: 92, resetsAt: iso(NOW + HOUR) }]
  expect((await turnEnds($, 't2')).text).toMatch(/Frogger ended the run: it has used its 1 usage window/)
})

test('in the last usage window a new sub-agent is refused, and the run ends only once the running ones are done', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock, { cap: 1 })
  const writer: AgentInfo = { id: 'a1', description: 'write the tests', type: 'general-purpose', status: 'running' }
  w.agents = [writer]
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]

  const launch = await $.tool.call({ tool: 'Agent', description: 'review', prompt: 'review it', subagent_type: 'general-purpose' })
  expect(launch.deny).toMatch(/last usage window/)
  expect(launch.deny).toMatch(/launch no new sub-agents/)
  expect(launch.deny).not.toMatch(/wakes/)
  expect(await $.tool.call({ tool: 'Bash', command: 'git status' })).toMatchObject({ result: 'ran' })
  const waiting = await turnEnds($, 't1')
  expect(waiting.text).toBe('done for now')

  w.agents = [{ ...writer, status: 'completed' }]
  const told = await $.tool.call({ tool: 'Bash', command: 'git status' })
  expect(told).toMatchObject({ result: 'ran' })
  expect(toldWith(told)).toMatch(/where things stand/)
  const shown = await turnEnds($, 't2')
  expect(shown.text).toMatch(/Frogger ended the run/)
})

test('a wake into a usage window another session used up stays in the same usage window, and in the last one does not end the run', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock, { cap: 2 })
  const firstReset = NOW + 2 * HOUR
  await stopAt($, w, clock, NOW + HOUR, 'five_hour', firstReset, 't1')
  await clock.set(firstReset + 5 * MINUTE)
  expect(w.submitted.at(-1)).toMatch(/usage window 2 of 2/)

  const usedUpReset = firstReset + 5 * HOUR
  await request($, 't2')
  w.readings = [{ kind: 'five_hour', percentUsed: 99, resetsAt: iso(usedUpReset) }]
  const again = await request($, 't3')
  expect(again.answer).toMatch(/same usage window/)

  await clock.set(usedUpReset + 5 * MINUTE)
  expect(w.submitted.at(-1)).toMatch(/usage window 2 of 2/)
})
