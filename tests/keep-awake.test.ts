import type { Engine, MockClock } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'
import { HOUR, iso, MINUTE, NOW, type Os, request, SKILL, startSession, TYPED, world } from './world'

async function turnOn($: Engine, clock: MockClock, goal = 'ship issue 412: done when its PR is open', cap?: number) {
  await $.command.run({ command: SKILL, args: goal, ...TYPED })
  await clock.settle()
  return $.tool.call({ tool: 'mcp__frogger__frogger_start', goal, ...(cap === undefined ? {} : { cap }) })
}

test('turning Frogger on starts a keep-awake command as a background Bash task', async ($, on) => {
  const w = world(on, { os: 'macos' })
  const clock = w.clock
  await startSession($)
  expect(w.started).toEqual([])

  await turnOn($, clock)

  expect(w.started).toEqual([{ command: expect.stringContaining('caffeinate -i'), taskId: 'b1' }])
})

const COMMANDS: Record<Os, RegExp> = {
  macos: /^exec caffeinate -i -w \$PPID$/,
  linux: /^exec systemd-inhibit --what=idle:sleep .* tail --pid=\$PPID -f \/dev\/null$/,
  windows: /^powershell\.exe .*SetThreadExecutionState\(\[uint32\]2147483649\)/,
}

for (const os of ['macos', 'linux', 'windows'] as const) {
  test(`on ${os} the keep-awake command is that system's own`, async ($, on) => {
    const w = world(on, { os })
    const clock = w.clock
    await startSession($)

    await turnOn($, clock)

    expect(w.started).toHaveLength(1)
    expect(w.started[0]?.command).toMatch(COMMANDS[os])
  })
}

test('frogger_done stops the keep-awake task', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)

  await $.tool.call({ tool: 'mcp__frogger__frogger_done' })

  expect(w.stopped).toEqual(['b1'])
})

test('/frogger off stops the keep-awake task, mid-pause too', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')

  await $.command.run({ command: SKILL, args: 'off', ...TYPED })

  expect(w.stopped).toEqual(['b1'])
})

// What Claude Code submits when a background task ends on its own (seen in a session, 2026-12-09).
const notification = (taskId: string, status = 'killed') => ({
  text:
    `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_01</tool-use-id>\n` +
    `<output-file>/tmp/tasks/${taskId}.output</output-file>\n<status>${status}</status>\n` +
    `<summary>Background command "Keep this machine awake while Frogger runs" was stopped</summary>\n` +
    `</task-notification>`,
  wait: false,
  origin: { kind: 'task-notification' as const },
})

test('when Claude Code stops the keep-awake task mid-pause, it starts again and the session stays asleep', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(NOW + 3 * HOUR) }]
  await request($, 't1')
  const before = w.submitted.length

  await clock.set(NOW + 40 * MINUTE)
  const ended = await $.prompt.submit(notification('b1'))

  expect(ended.drop).toBeDefined()
  expect(w.submitted).toHaveLength(before)
  expect(w.started.map(s => s.taskId)).toEqual(['b1', 'b2'])
  expect(w.requests).toEqual([])
})

test("another background task's notification reaches the model as before", async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)

  const other = await $.prompt.submit(notification('bOther', 'completed'))

  expect(other.drop).toBeUndefined()
  expect(w.submitted.at(-1)).toContain('<task-id>bOther</task-id>')
  expect(w.started).toHaveLength(1)
})

test('when Bash is refused, Frogger still turns on, warns at the start, and still guards the limits', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  w.refuseBash = 'Permission to use Bash has been denied by policy.'
  await startSession($)

  const started = await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(NOW + HOUR) }]
  const refused = await request($, 't1')

  expect(started.result).toMatch(/Frogger is on/)
  expect(started.result).toMatch(/can't keep this machine awake/)
  expect(w.logs.join('\n')).toMatch(/can't keep this machine awake/)
  expect(refused.answer).toMatch(/Frogger paused this session/)
  expect(w.requests).toEqual([])
})

test('a keep-awake task that ends right after it starts is not started again, and Frogger warns', async ($, on) => {
  const w = world(on, { os: 'linux' })
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)

  await clock.set(NOW + MINUTE)
  await $.prompt.submit(notification('b1', 'failed'))

  expect(w.started).toHaveLength(1)
  expect(w.logs.join('\n')).toMatch(/can't keep this machine awake/)
})

test('a reload partway through a run starts a fresh keep-awake task and stops the old one', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)

  await startSession($)

  expect(w.started.map(s => s.taskId)).toEqual(['b1', 'b2'])
  expect(w.stopped).toEqual(['b1'])
})

test('closing the session stops the keep-awake task', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)

  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } })

  expect(w.stopped).toEqual(['b1'])
})

test("the model's own call of the keep-awake command is not let through by Frogger", async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)

  const call = await $.tool.call({ tool: 'Bash', command: w.started[0]?.command ?? '', run_in_background: true })

  expect(call.isError ?? call.deny !== undefined).toBe(true)
  expect(w.started).toHaveLength(1)
})

test('a restart of the process mid-run (the Desktop app updating) starts keep-awake again', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock)

  w.forgetState()
  await startSession($)

  expect(w.started.map(s => s.taskId)).toEqual(['b1', 'b2'])
})

test('a run that ends at the stop in its last usage window stops the keep-awake task', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock, 'ship issue 412', 1)

  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(NOW + HOUR) }]
  const refused = await request($, 't1')

  expect(refused.answer).toMatch(/Frogger ended the run/)
  expect(w.stopped).toEqual(['b1'])
})

test("a run that ends at its last usage window's soft stop stops the keep-awake task with the turn", async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await startSession($)
  await turnOn($, clock, 'ship issue 412', 1)
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]

  const shown = await $.turn.complete({ turnId: 't1', answer: 'done for now', durationMs: 1, isAborted: false, reason: 'answer' })

  expect(shown.text).toMatch(/Frogger ended the run/)
  expect(w.stopped).toEqual(['b1'])
})
