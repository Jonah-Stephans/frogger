import type { Engine, MockClock } from 'claude-code/testing'
import type { AgentInfo } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { HOUR, iso, MINUTE, NOW, request, toldWith, TYPED, world } from './world'

async function start($: Engine, clock: MockClock) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'frogger:frogger', args: 'ship issue 412', ...TYPED })
  await clock.settle()
  await $.tool.call({ tool: 'mcp__frogger__frogger_start', goal: 'ship issue 412: done when its PR is open' })
}

const launch = ($: Engine, agentId?: string) =>
  $.tool.call({ tool: 'Agent', description: 'review the diff', prompt: 'Review the diff.', agentId })

const agent = (id: string, description: string, status: AgentInfo['status'] = 'running'): AgentInfo => ({
  id,
  description,
  type: 'general-purpose',
  status,
})

test('at 90% of the 5-hour usage window a new sub-agent is refused with what to do', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)

  w.readings = [{ kind: 'five_hour', percentUsed: 89.9, resetsAt: iso(NOW + HOUR) }]
  const allowed = await launch($)
  w.readings = [{ kind: 'five_hour', percentUsed: 90, resetsAt: iso(NOW + HOUR) }]
  const refused = await launch($)

  expect(allowed.deny).toBeUndefined()
  expect(w.ran).toEqual(['Agent'])
  expect(refused.deny).toMatch(/5-hour usage window/)
  expect(refused.deny).toMatch(/Start no new work/)
  expect(refused.deny).toMatch(/let the sub-agents already running finish/i)
  expect(refused.deny).toMatch(/end your turn/)
})

test('at 95% of the weekly usage window a new sub-agent is refused, from a sub-agent too', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)

  w.readings = [
    { kind: 'five_hour', percentUsed: 20, resetsAt: iso(NOW + HOUR) },
    { kind: 'seven_day', percentUsed: 94.9, resetsAt: iso(NOW + 48 * HOUR) },
  ]
  const allowed = await launch($)
  w.readings = [
    { kind: 'five_hour', percentUsed: 20, resetsAt: iso(NOW + HOUR) },
    { kind: 'seven_day', percentUsed: 95, resetsAt: iso(NOW + 48 * HOUR) },
  ]
  const refused = await launch($)
  const nested = await launch($, 'a1')

  expect(allowed.deny).toBeUndefined()
  expect(refused.deny).toMatch(/your weekly usage window is nearly used up/)
  expect(nested.deny).toMatch(/your weekly usage window is nearly used up/)
  expect(w.ran).toEqual(['Agent'])
})

test('at the soft stop the sub-agents already running keep working', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.agents = [agent('a1', 'review the diff'), agent('a2', 'run the tests')]
  w.readings = [{ kind: 'five_hour', percentUsed: 92, resetsAt: iso(NOW + HOUR) }]

  await launch($)
  const edited = await $.tool.call({ tool: 'Edit', file_path: 'a.ts', old_string: 'a', new_string: 'b', agentId: 'a1' })
  const tested = await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'a2' })
  await request($, 't1', 'a1')

  expect(edited.deny).toBeUndefined()
  expect(tested.deny).toBeUndefined()
  expect(w.ran).toEqual(['a1:Edit', 'a2:Bash'])
  expect(w.requesters).toEqual(['a1'])
  expect(w.stopped).toEqual([])
})

test('a single agent with no sub-agents gets the soft-stop message once, with the result of its next tool call, which runs', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.agents = [agent('a0', 'earlier search', 'completed')]
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]

  const first = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  const second = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  const third = await $.tool.call({ tool: 'Read', file_path: 'a.ts' })

  expect(first).toMatchObject({ result: 'ran' })
  expect(toldWith(first)).toMatch(/your 5-hour usage window is nearly used up/)
  expect(toldWith(first)).toMatch(/end your turn/)
  expect(toldWith(second)).toBeUndefined()
  expect(toldWith(third)).toBeUndefined()
  expect(w.ran).toEqual(['Bash', 'Bash', 'Read'])
})

test('an orchestrator with sub-agents running is told when it launches one, not on its other calls', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.agents = [agent('a1', 'review the diff')]
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]

  const read = await $.tool.call({ tool: 'Read', file_path: 'plan.md' })
  const refused = await launch($)
  w.agents = [agent('a1', 'review the diff', 'completed')]
  const after = await $.tool.call({ tool: 'Bash', command: 'git status' })

  expect(read.deny).toBeUndefined()
  expect(refused.deny).toMatch(/nearly used up/)
  expect(after.deny).toBeUndefined()
  expect(w.ran).toEqual(['Read', 'Bash'])
})

test('frogger_done still ends the run at the soft stop', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]

  const done = await $.tool.call({ tool: 'mcp__frogger__frogger_done' })

  expect(done).toMatchObject({ result: expect.stringContaining('Frogger is off') })
})

test('the soft-stop message comes again in a later usage window', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]
  const first = await $.tool.call({ tool: 'Bash', command: 'npm test' })

  await clock.set(NOW + 2 * HOUR)
  w.readings = [{ kind: 'five_hour', percentUsed: 10, resetsAt: iso(NOW + 6 * HOUR) }]
  const fresh = await $.tool.call({ tool: 'Bash', command: 'npm test' })
  w.readings = [{ kind: 'five_hour', percentUsed: 90, resetsAt: iso(NOW + 6 * HOUR) }]
  const again = await $.tool.call({ tool: 'Bash', command: 'npm test' })

  expect(toldWith(first)).toMatch(/nearly used up/)
  expect(toldWith(fresh)).toBeUndefined()
  expect(toldWith(again)).toMatch(/nearly used up/)
  expect(w.ran).toEqual(['Bash', 'Bash', 'Bash'])
})

test("at the hard stop a sub-agent's model request is refused and the running sub-agents are stopped", async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.agents = [agent('a0', 'earlier search', 'completed'), agent('a1', 'review the diff'), agent('a2', 'run the tests')]
  w.readings = [{ kind: 'five_hour', percentUsed: 95, resetsAt: iso(NOW + HOUR) }]

  const refused = await request($, 't1', 'a1')
  await clock.settle()

  expect(w.requesters).toEqual([])
  expect(refused.answer).toMatch(/Frogger paused this session/)
  expect(w.aborted).toEqual([])
  expect(w.stopped.sort()).toEqual(['a1', 'a2'])
})

test('a weekly hard stop met by the main agent stops the background sub-agents too', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.agents = [agent('a1', 'review the diff'), agent('a2', 'wait on its own sub-agent', 'waiting')]
  w.readings = [{ kind: 'seven_day', percentUsed: 98, resetsAt: iso(NOW + 48 * HOUR) }]

  await request($, 't1')
  await clock.settle()
  const late = await request($, 't2', 'a1')

  expect(w.aborted).toEqual(['t1'])
  expect(w.stopped.sort()).toEqual(['a1', 'a2'])
  expect(late.answer).toMatch(/Frogger paused this session/)
  expect(w.requesters).toEqual([])
})

test('the wake message lists the sub-agents the hard stop cut off, with what each was doing', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.agents = [
    agent('a0', 'search the codebase', 'completed'),
    agent('a1', 'review the diff'),
    { ...agent('a2', 'run the tests'), type: 'test-runner' },
  ]
  const reset = NOW + HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1', 'a1')
  await request($, 't2')
  await clock.settle()

  await clock.set(reset + 5 * MINUTE)

  expect(w.submitted).toHaveLength(1)
  const wake = w.submitted[0]
  expect(wake).toMatch(/your 5-hour usage window is open again/)
  expect(wake).toMatch(/review the diff/)
  expect(wake).toMatch(/run the tests \(test-runner, id a2\)/)
  expect(wake).not.toMatch(/search the codebase/)
  expect(wake).toMatch(/Send that work out again/)
})

test('a wake with no sub-agents cut off lists none, and a later wake does not repeat an earlier list', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.agents = [agent('a1', 'review the diff')]
  const reset = NOW + HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 96, resetsAt: iso(reset) }]
  await request($, 't1')
  await clock.settle()
  await clock.set(reset + 5 * MINUTE)

  const later = reset + 3 * HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(later) }]
  await request($, 't2')
  await clock.settle()
  await clock.set(later + 5 * MINUTE)

  expect(w.submitted).toHaveLength(2)
  expect(w.submitted[0]).toMatch(/review the diff/)
  expect(w.submitted[1]).not.toMatch(/review the diff/)
  expect(w.submitted[1]).not.toMatch(/sub-agent/)
})

test("when usage can't be read, new sub-agents are refused and other calls run", async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.usageBroken = true

  const refused = await launch($)
  const read = await $.tool.call({ tool: 'Read', file_path: 'a.ts' })

  expect(refused.deny).toMatch(/Start no new work/)
  expect(read.deny).toBeUndefined()
  expect(w.ran).toEqual(['Read'])
})

test('FROGGER_TEST_SOFT_THRESHOLDS moves the soft stops, for a hand run', async ($, on) => {
  const w = world(on, { env: { FROGGER_TEST_SOFT_THRESHOLDS: '0,1000' } })
  const clock = w.clock
  await start($, clock)
  w.readings = [
    { kind: 'five_hour', percentUsed: 0, resetsAt: iso(NOW + HOUR) },
    { kind: 'seven_day', percentUsed: 120, resetsAt: iso(NOW + 48 * HOUR) },
  ]

  const refused = await launch($)

  expect(refused.deny).toMatch(/your 5-hour usage window is nearly used up/)
})

// The main agent (or, with `agentId`, a sub-agent) ends its turn.
const endTurn = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.complete({ turnId, answer: 'stopping here', durationMs: 1000, isAborted: false, reason: 'answer', agentId })

test('once the main turn ends at the soft stop the session pauses, and wakes when the usage window reopens', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  const reset = NOW + HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(reset) }]
  await $.tool.call({ tool: 'Bash', command: 'npm test' })

  await endTurn($, 't1')
  const typed = await request($, 't2')
  await clock.set(reset + 5 * MINUTE - 1)
  expect(w.submitted).toEqual([])
  await clock.set(reset + 5 * MINUTE)

  expect(typed.answer).toMatch(/Frogger paused this session/)
  expect(w.requesters).toEqual([])
  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(/your 5-hour usage window is open again/)
})

test('at the soft stop the session waits for running sub-agents before it pauses', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.agents = [agent('a1', 'review the diff')]
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]
  await launch($)
  await endTurn($, 't1')

  await request($, 't2', 'a1')
  const edited = await $.tool.call({ tool: 'Edit', file_path: 'a.ts', old_string: 'a', new_string: 'b', agentId: 'a1' })
  await endTurn($, 't2', 'a1')
  w.agents = [agent('a1', 'review the diff', 'completed')]
  await request($, 't3')
  await endTurn($, 't3')
  const after = await request($, 't4')

  expect(edited.deny).toBeUndefined()
  expect(w.requesters).toEqual(['a1', 'main'])
  expect(after.answer).toMatch(/Frogger paused this session/)
})

test('a main turn that ends below the soft stop does not pause the session', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 89, resetsAt: iso(NOW + HOUR) }]

  await endTurn($, 't1')
  const next = await request($, 't2')

  expect(next.answer).toBe('working')
})

test('a main turn the user interrupts at the soft stop does not pause the session: the user is there', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await start($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]

  await $.turn.complete({ turnId: 't1', answer: 'half', durationMs: 1000, isAborted: true, reason: 'aborted' })
  const typed = await request($, 't2')

  expect(typed.answer).toBe('working')
  expect(w.requesters).toEqual(['main'])
})
