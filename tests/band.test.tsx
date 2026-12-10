import type { Engine, MockClock, Mounted } from 'claude-code/testing'
import type { AgentInfo, On, SessionRateLimit } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// Frogger 9 (dotfiles#102): while a run is on, a label at the right of the prompt footer says what Frogger is doing,
// beside the engine's own mode labels. Words only (docs/band.md).

// Local times, so the clock time the label shows doesn't depend on the machine's time zone.
const NOW = new Date(2027, 0, 15, 12, 0).getTime()
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const SKILL = 'frogger:frogger'
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as const
const MAC_MARKER = '/System/Library/CoreServices/SystemVersion.plist'

const iso = (ms: number) => new Date(ms).toISOString()

const PLUGGED_IN = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=7340131)\t71%; charging; 0:59 remaining present: true\n"
const LOW = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=7340131)\t8%; discharging; 0:21 remaining present: true\n"

// Stands for the engine and the machine beneath the mod: the account's usage readings, what the Mac's battery
// command prints, and whether a policy refuses the keep-awake command.
function world(on: On, os: 'macos' | 'linux' = 'macos', env: Record<string, string> = {}) {
  const w = {
    readings: [
      { kind: 'five_hour', percentUsed: 10, resetsAt: iso(NOW + 4 * HOUR) },
      { kind: 'seven_day', percentUsed: 10, resetsAt: iso(NOW + 100 * HOUR) },
    ] as SessionRateLimit[],
    battery: PLUGGED_IN,
    keepAwakeDeny: undefined as string | undefined,
    subagents: [] as AgentInfo[],
  }
  mock.env(on, env)
  on('fs.exists', (_, e) => ({ value: os === 'macos' && e.path === MAC_MARKER }))
  mock.store(on)
  on('session.id', () => ({ value: 's1' }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: w.battery, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('agent.list', () => ({ value: w.subagents }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__frogger__${e.name}` } }))
  on('command.run', () => ({ text: '' }))
  on('ui.log', () => ({ value: undefined }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: w.readings } }))
  on('turn.abort', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'working' }
    return { turnId: e.turnId, index: e.index, answer: 'working', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  on('tool.check', (_, e) => ({ decision: e.tool === 'Bash' ? ('ask' as const) : ('allow' as const) }))
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    if (w.keepAwakeDeny !== undefined) return { deny: w.keepAwakeDeny }
    return { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: e.run_in_background ? 'b1' : undefined } }
  })
  on('tool.call', { tool: 'TaskStop' }, (_, e) => ({
    result: { message: 'stopped', task_id: e.task_id ?? '', task_type: 'local_bash' },
  }))
  on('tool.call', () => ({ result: 'ran' }))
  return w
}

async function request($: Engine, turnId: string) {
  const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  for (;;) {
    const item = await stream.next()
    if (item.done) return item.value
  }
}

async function turnOn($: Engine, clock: MockClock, cap?: number) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: SKILL, args: 'ship issue 412', ...TYPED })
  await clock.settle()
  const goal = 'ship issue 412: done when its PR is open'
  await $.tool.call({ tool: 'mcp__frogger__frogger_start', goal, ...(cap === undefined ? {} : { cap }) })
  await clock.settle()
}

// What Claude Code submits when a background task ends on its own (seen in a session, 2026-12-09).
const ended = (taskId: string) => ({
  text:
    `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_01</tool-use-id>\n` +
    `<output-file>/tmp/tasks/${taskId}.output</output-file>\n<status>failed</status>\n` +
    `<summary>Background command "Keep this machine awake while Frogger runs" failed</summary>\n` +
    `</task-notification>`,
  wait: false,
  origin: { kind: 'task-notification' as const },
})

const atSoftStop = (w: ReturnType<typeof world>) => {
  w.readings = [
    { kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + 2 * HOUR) },
    { kind: 'seven_day', percentUsed: 10, resetsAt: iso(NOW + 100 * HOUR) },
  ]
}

// The prompt footer's mode labels, as the engine asks the plugins for them.
const footer = (surface: 'terminal' | 'desktop', modes: string[] = []) =>
  ({ plugin: 'frogger', surface, component: 'SessionMode', props: { modes } }) as const

// Frogger's label as it reads: the text of every Text in the drawing after the engine's own labels.
async function label(ui: Pick<Mounted, 'findAll'>) {
  const texts = await ui.findAll({ type: 'Text' })
  const start = texts.findIndex(t => t.text === 'Frogger')
  return start === -1 ? undefined : texts.slice(start).map(t => t.text).join('')
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`while a run works, the footer says which usage window it is in (${surface})`, async ($, on) => {
    world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger working, usage window 1 of 3')
    await ui.unmount()
  })

  test(`near a usage limit, the footer says the run is wrapping up (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)
    atSoftStop(w)
    await $.tool.call({ tool: 'Read', file_path: '/x' })

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger wrapping up, usage window 1 of 3')
    await ui.unmount()
  })

  test(`an orchestrator waiting on its sub-agents near a limit is wrapping up too (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)
    w.subagents = [{ id: 'a1', description: 'Write the tests', type: 'general-purpose', status: 'running' }]
    atSoftStop(w)
    // The main agent isn't told while a sub-agent runs, and the sub-agent carries on.
    await $.tool.call({ tool: 'Read', file_path: '/x', agentId: 'a1' })

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger wrapping up, usage window 1 of 3')
    await ui.unmount()
  })

  test(`in the last usage window, near its limit, the run is wrapping up (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock, 1)
    atSoftStop(w)
    await $.tool.call({ tool: 'Read', file_path: '/x' })

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger wrapping up, usage window 1 of 1')
    await ui.unmount()
  })

  test(`paused at a usage limit, the footer says until when, and which usage window comes next (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)
    w.readings = [
      { kind: 'five_hour', percentUsed: 96, resetsAt: iso(new Date(2027, 0, 15, 15, 35).getTime()) },
      { kind: 'seven_day', percentUsed: 10, resetsAt: iso(NOW + 100 * HOUR) },
    ]
    await request($, 't1')

    const ui = await $.ui.mount(footer(surface))
    // The wake comes 5 minutes after the reset, in the user's own time format (en-US here: "3:40 PM").
    expect(await label(ui)).toMatch(/^Frogger paused until (3:40 PM|15:40), then usage window 2 of 3$/)
    await ui.unmount()
  })

  test(`after the wake, the footer says the run works in the next usage window (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)
    atSoftStop(w)
    await $.tool.call({ tool: 'Read', file_path: '/x' })
    w.readings = [
      { kind: 'five_hour', percentUsed: 96, resetsAt: iso(NOW + 2 * HOUR) },
      { kind: 'seven_day', percentUsed: 10, resetsAt: iso(NOW + 100 * HOUR) },
    ]
    await request($, 't1')
    w.readings = [{ kind: 'seven_day', percentUsed: 12, resetsAt: iso(NOW + 100 * HOUR) }]
    await clock.advance(2 * HOUR + 6 * MINUTE)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger working, usage window 2 of 3')
    await ui.unmount()
  })

  test(`a wait into another day names the day (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)
    // NOW is Friday 15 January 2027; the weekly usage window reopens on Monday.
    w.readings = [
      { kind: 'five_hour', percentUsed: 10, resetsAt: iso(NOW + 4 * HOUR) },
      { kind: 'seven_day', percentUsed: 99, resetsAt: iso(new Date(2027, 0, 18, 15, 35).getTime()) },
    ]
    await request($, 't1')

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toMatch(/^Frogger paused until Mon (3:40 PM|15:40), then usage window 2 of 3$/)
    await ui.unmount()
  })

  test(`on a low battery, the footer says it waits for the plug, not for a time (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)
    w.battery = LOW
    await clock.advance(5 * MINUTE)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger paused until plugged in')
    await ui.unmount()
  })

  test(`when a policy refuses keep-awake, the footer warns for the whole run (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = mock.clock(on, { now: NOW })
    w.keepAwakeDeny = 'Denied by your organization'
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe("Frogger working, usage window 1 of 3, can't keep this Mac awake")
    await ui.unmount()

    w.battery = LOW
    await clock.advance(5 * MINUTE)
    const paused = await $.ui.mount(footer(surface))
    expect(await label(paused)).toBe("Frogger paused until plugged in, can't keep this Mac awake")
    await paused.unmount()
  })

  test(`when the keep-awake command ends as soon as it starts, the footer warns (${surface})`, async ($, on) => {
    world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)
    await clock.advance(MINUTE)
    await $.prompt.submit(ended('b1'))

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe("Frogger working, usage window 1 of 3, can't keep this Mac awake")
    await ui.unmount()
  })

  test(`on a machine other than a Mac, the warning names the computer (${surface})`, async ($, on) => {
    const w = world(on, 'linux')
    const clock = mock.clock(on, { now: NOW })
    w.keepAwakeDeny = 'Denied by your organization'
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe("Frogger working, usage window 1 of 3, can't keep this computer awake")
    await ui.unmount()
  })

  test(`with Frogger off, the footer shows only the engine's labels (${surface})`, async ($, on) => {
    world(on)
    mock.clock(on, { now: NOW })
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    const ui = await $.ui.mount(footer(surface, ['focus']))
    expect(await label(ui)).toBeUndefined()
    expect(await ui.keepsBeneath()).toBe(true)
    await ui.unmount()
  })

  test(`the engine's own mode labels stay, with Frogger's after them (${surface})`, async ($, on) => {
    world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface, ['focus', 'memory paused']))
    expect(await ui.keepsBeneath()).toBe(true)
    expect(await label(ui)).toBe('Frogger working, usage window 1 of 3')
    await ui.unmount()
  })

  test(`the label goes once the run ends (${surface})`, async ($, on) => {
    world(on)
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)
    await $.command.run({ command: SKILL, args: 'off', ...TYPED })

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBeUndefined()
    await ui.unmount()
  })

  // Switches for a hand run, so each state can be seen in a real session.
  test(`FROGGER_TEST_BATTERY=<percent> reads as on battery at that charge, for a hand run (${surface})`, async ($, on) => {
    world(on, 'macos', { FROGGER_TEST_BATTERY: '8' })
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger paused until plugged in')
    await ui.unmount()
  })

  test(`FROGGER_TEST_NO_KEEP_AWAKE=1 stands for keep-awake refused, for a hand run (${surface})`, async ($, on) => {
    world(on, 'macos', { FROGGER_TEST_NO_KEEP_AWAKE: '1' })
    const clock = mock.clock(on, { now: NOW })
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe("Frogger working, usage window 1 of 3, can't keep this Mac awake")
    await ui.unmount()
  })
}
