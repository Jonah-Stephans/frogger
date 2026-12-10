import type { Engine, MockClock, Mounted } from 'claude-code/testing'
import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { HOUR, iso, MAC, MINUTE, request, SKILL, TYPED, world as sharedWorld, type WorldOptions } from './world'

// Frogger 9 (dotfiles#102): while a run is on, a label at the right of the prompt footer says what Frogger is doing,
// beside the engine's own mode labels. Words only (docs/band.md).

// Local times, so the clock time the label shows doesn't depend on the machine's time zone.
const NOW = new Date(2027, 0, 15, 12, 0).getTime()

function world(on: On, options: WorldOptions = {}) {
  return sharedWorld(on, { now: NOW, ...options })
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
    const w = world(on)
    const clock = w.clock
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger working, usage window 1 of 3')
    await ui.unmount()
  })

  test(`near a usage limit, the footer says the run is wrapping up (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = w.clock
    await turnOn($, clock)
    atSoftStop(w)
    await $.tool.call({ tool: 'Read', file_path: '/x' })

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger wrapping up, usage window 1 of 3')
    await ui.unmount()
  })

  test(`an orchestrator waiting on its sub-agents near a limit is wrapping up too (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = w.clock
    await turnOn($, clock)
    w.agents = [{ id: 'a1', description: 'Write the tests', type: 'general-purpose', status: 'running' }]
    atSoftStop(w)
    // The main agent isn't told while a sub-agent runs, and the sub-agent carries on.
    await $.tool.call({ tool: 'Read', file_path: '/x', agentId: 'a1' })

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger wrapping up, usage window 1 of 3')
    await ui.unmount()
  })

  test(`in the last usage window, near its limit, the run is wrapping up (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = w.clock
    await turnOn($, clock, 1)
    atSoftStop(w)
    await $.tool.call({ tool: 'Read', file_path: '/x' })

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger wrapping up, usage window 1 of 1')
    await ui.unmount()
  })

  test(`paused at a usage limit, the footer says until when, and which usage window comes next (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = w.clock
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
    const clock = w.clock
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
    const clock = w.clock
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
    const clock = w.clock
    await turnOn($, clock)
    w.battery = MAC.low
    await clock.advance(5 * MINUTE)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger paused until plugged in')
    await ui.unmount()
  })

  test(`when a policy refuses keep-awake, the footer warns for the whole run (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = w.clock
    w.refuseBash = 'Denied by your organization'
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe("Frogger working, usage window 1 of 3, can't keep this Mac awake")
    await ui.unmount()

    w.battery = MAC.low
    await clock.advance(5 * MINUTE)
    const paused = await $.ui.mount(footer(surface))
    expect(await label(paused)).toBe("Frogger paused until plugged in, can't keep this Mac awake")
    await paused.unmount()
  })

  test(`when the keep-awake command ends as soon as it starts, the footer warns (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = w.clock
    await turnOn($, clock)
    await clock.advance(MINUTE)
    await $.prompt.submit(ended('b1'))

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe("Frogger working, usage window 1 of 3, can't keep this Mac awake")
    await ui.unmount()
  })

  test(`on a machine other than a Mac, the warning names the computer (${surface})`, async ($, on) => {
    const w = world(on, { os: 'linux' })
    const clock = w.clock
    w.refuseBash = 'Denied by your organization'
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe("Frogger working, usage window 1 of 3, can't keep this computer awake")
    await ui.unmount()
  })

  test(`with Frogger off, the footer shows only the engine's labels (${surface})`, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    const ui = await $.ui.mount(footer(surface, ['focus']))
    expect(await label(ui)).toBeUndefined()
    expect(await ui.keepsBeneath()).toBe(true)
    await ui.unmount()
  })

  test(`the engine's own mode labels stay, with Frogger's after them (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = w.clock
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface, ['focus', 'memory paused']))
    expect(await ui.keepsBeneath()).toBe(true)
    expect(await label(ui)).toBe('Frogger working, usage window 1 of 3')
    await ui.unmount()
  })

  test(`the label goes once the run ends (${surface})`, async ($, on) => {
    const w = world(on)
    const clock = w.clock
    await turnOn($, clock)
    await $.command.run({ command: SKILL, args: 'off', ...TYPED })

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBeUndefined()
    await ui.unmount()
  })

  // Switches for a hand run, so each state can be seen in a real session.
  test(`FROGGER_TEST_BATTERY=<percent> reads as on battery at that charge, for a hand run (${surface})`, async ($, on) => {
    const w = world(on, { env: { FROGGER_TEST_BATTERY: '8' } })
    const clock = w.clock
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe('Frogger paused until plugged in')
    await ui.unmount()
  })

  test(`FROGGER_TEST_NO_KEEP_AWAKE=1 stands for keep-awake refused, for a hand run (${surface})`, async ($, on) => {
    const w = world(on, { env: { FROGGER_TEST_NO_KEEP_AWAKE: '1' } })
    const clock = w.clock
    await turnOn($, clock)

    const ui = await $.ui.mount(footer(surface))
    expect(await label(ui)).toBe("Frogger working, usage window 1 of 3, can't keep this Mac awake")
    await ui.unmount()
  })
}
