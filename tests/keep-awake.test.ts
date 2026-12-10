import type { Engine, MockClock } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const SKILL = 'frogger:frogger'
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as const
const MAC_MARKER = '/System/Library/CoreServices/SystemVersion.plist'

const iso = (ms: number) => new Date(ms).toISOString()

type Os = 'macos' | 'linux' | 'windows'

// Stands for the engine and the machine beneath the mod. `os` is the machine; `started` the background Bash
// commands that reached the engine (the keep-awake tasks), with the task id each got; `stopped` the task ids
// TaskStop reached; `refuseBash` makes the engine refuse a background Bash call with that reason. `passed` holds
// prompts that got past the mod, `requests` the model requests that reached the model. `isStateForgotten` stands
// for a new process (the Desktop app restarting): the session's state reads empty until the mod writes it.
function world(on: On, os: Os = 'macos', env: Record<string, string> = {}) {
  const w = {
    // A subscription well under its stops: Frogger refuses to start on an account with no usage windows.
    readings: [
      { kind: 'five_hour', percentUsed: 10 },
      { kind: 'seven_day', percentUsed: 10 },
    ] as SessionRateLimit[],
    started: [] as { command: string; taskId: string; isBackground: boolean }[],
    stopped: [] as string[],
    refuseBash: undefined as string | undefined,
    passed: [] as string[],
    requests: [] as string[],
    logs: [] as string[],
    isStateForgotten: false,
  }
  mock.env(on, os === 'windows' ? { OS: 'Windows_NT', ...env } : env)
  on('fs.exists', (_, e) => ({ value: os === 'macos' && e.path === MAC_MARKER }))
  mock.store(on)
  on('session.id', () => ({ value: 's1' }))
  // A new process: the session's state reads empty until the mod writes it again; the store keeps what it held.
  on('state.get', (_, e, next) => (w.isStateForgotten ? { value: { value: undefined, version: 0 } } : next(e)))
  on('state.set', (_, e, next) => {
    w.isStateForgotten = false
    return next(e)
  })
  on('agent.list', () => ({ value: [] }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__frogger__${e.name}` } }))
  on('command.run', () => ({ text: '' }))
  on('ui.log', (_, e) => {
    w.logs.push(e.text)
    return { value: undefined }
  })
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: w.readings } }))
  on('turn.abort', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    w.passed.push(e.text)
    return { text: e.text }
  })
  on('turn.step', async function* (_, e) {
    w.requests.push(e.turnId)
    yield { kind: 'text', index: 0, text: 'working' }
    return { turnId: e.turnId, index: e.index, answer: 'working', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  // No settings rule allows a keep-awake command: the session's own verdict on Bash is an ask. TaskStop needs no
  // permission.
  on('tool.check', (_, e) => ({ decision: e.tool === 'Bash' ? ('ask' as const) : ('allow' as const) }))
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    if (w.refuseBash !== undefined) return { deny: w.refuseBash }
    const taskId = `b${w.started.length + 1}`
    w.started.push({ command: e.command, taskId, isBackground: e.run_in_background === true })
    return {
      result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: e.run_in_background ? taskId : undefined },
    }
  })
  on('tool.call', { tool: 'TaskStop' }, (_, e) => {
    w.stopped.push(e.task_id ?? '')
    return { result: { message: 'stopped', task_id: e.task_id ?? '', task_type: 'local_bash' } }
  })
  return w
}

async function start($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

// One model request of a turn, as the engine sends it; resolves to the response the chain settled on.
async function request($: Engine, turnId: string) {
  const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  for (;;) {
    const item = await stream.next()
    if (item.done) return item.value
  }
}

async function turnOn($: Engine, clock: MockClock, goal = 'ship issue 412: done when its PR is open', cap?: number) {
  await $.command.run({ command: SKILL, args: goal, ...TYPED })
  await clock.settle()
  return $.tool.call({ tool: 'mcp__frogger__frogger_start', goal, ...(cap === undefined ? {} : { cap }) })
}

test('turning Frogger on starts a keep-awake command as a background Bash task', async ($, on) => {
  const w = world(on, 'macos')
  const clock = mock.clock(on, { now: NOW })
  await start($)
  expect(w.started).toEqual([])

  await turnOn($, clock)

  expect(w.started).toEqual([{ command: expect.stringContaining('caffeinate -i'), taskId: 'b1', isBackground: true }])
})

const COMMANDS: Record<Os, RegExp> = {
  macos: /^exec caffeinate -i -w \$PPID$/,
  linux: /^exec systemd-inhibit --what=idle:sleep .* tail --pid=\$PPID -f \/dev\/null$/,
  windows: /^powershell\.exe .*SetThreadExecutionState\(\[uint32\]2147483649\)/,
}

for (const os of ['macos', 'linux', 'windows'] as const) {
  test(`on ${os} the keep-awake command is that system's own`, async ($, on) => {
    const w = world(on, os)
    const clock = mock.clock(on, { now: NOW })
    await start($)

    await turnOn($, clock)

    expect(w.started).toHaveLength(1)
    expect(w.started[0]?.command).toMatch(COMMANDS[os])
  })
}

test('frogger_done stops the keep-awake task', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  await $.tool.call({ tool: 'mcp__frogger__frogger_done' })

  expect(w.stopped).toEqual(['b1'])
})

test('/frogger off stops the keep-awake task, mid-pause too', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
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
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(NOW + 3 * HOUR) }]
  await request($, 't1')
  const before = w.passed.length

  await clock.set(NOW + 40 * MINUTE)
  const ended = await $.prompt.submit(notification('b1'))

  expect(ended.drop).toBeDefined()
  expect(w.passed).toHaveLength(before)
  expect(w.started.map(s => s.taskId)).toEqual(['b1', 'b2'])
  expect(w.requests).toEqual([])
})

test("another background task's notification reaches the model as before", async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  const other = await $.prompt.submit(notification('bOther', 'completed'))

  expect(other.drop).toBeUndefined()
  expect(w.passed.at(-1)).toContain('<task-id>bOther</task-id>')
  expect(w.started).toHaveLength(1)
})

test('when Bash is refused, Frogger still turns on, warns at the start, and still guards the limits', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  w.refuseBash = 'Permission to use Bash has been denied by policy.'
  await start($)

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
  const w = world(on, 'linux')
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  await clock.set(NOW + MINUTE)
  await $.prompt.submit(notification('b1', 'failed'))

  expect(w.started).toHaveLength(1)
  expect(w.logs.join('\n')).toMatch(/can't keep this machine awake/)
})

test('a reload partway through a run starts a fresh keep-awake task and stops the old one', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  await start($)

  expect(w.started.map(s => s.taskId)).toEqual(['b1', 'b2'])
  expect(w.stopped).toEqual(['b1'])
})

test('closing the session stops the keep-awake task', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } })

  expect(w.stopped).toEqual(['b1'])
})

test("the model's own call of the keep-awake command is not let through by Frogger", async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  const call = await $.tool.call({ tool: 'Bash', command: w.started[0]?.command ?? '', run_in_background: true })

  expect(call.isError ?? call.deny !== undefined).toBe(true)
  expect(w.started).toHaveLength(1)
})

test('a restart of the process mid-run (the Desktop app updating) starts keep-awake again', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock)

  w.isStateForgotten = true
  await start($)

  expect(w.started.map(s => s.taskId)).toEqual(['b1', 'b2'])
})

test('a run that ends at the stop in its last usage window stops the keep-awake task', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock, 'ship issue 412', 1)

  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(NOW + HOUR) }]
  const refused = await request($, 't1')

  expect(refused.answer).toMatch(/Frogger ended the run/)
  expect(w.stopped).toEqual(['b1'])
})

test("a run that ends at its last usage window's soft stop stops the keep-awake task with the turn", async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await start($)
  await turnOn($, clock, 'ship issue 412', 1)
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]

  const shown = await $.turn.complete({ turnId: 't1', answer: 'done for now', durationMs: 1, isAborted: false, reason: 'answer' })

  expect(shown.text).toMatch(/Frogger ended the run/)
  expect(w.stopped).toEqual(['b1'])
})
