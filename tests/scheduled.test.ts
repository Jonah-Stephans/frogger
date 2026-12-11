import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { HOUR, iso, MAC, MINUTE, request, SKILL, START, TYPED, world as sharedWorld, type WorldOptions } from './world'

// A scheduled start (docs/decisions.md): `/frogger at 7:20am <goal>` turns the run on now and starts it later. Until
// then the run waits as in a pause, with nothing sent to the model; at the start time Frogger starts the work itself,
// by running the slash command the user paired with the goal (which runs a skill the model may not start), or with a
// prompt. A command paired with a run that starts at once is run by Frogger too.

// Local times, so the tests don't depend on the machine's time zone: 3 AM on a Friday.
const NOW = new Date(2027, 0, 15, 3, 0).getTime()
const at = (hours: number, minutes: number, days = 0) => new Date(2027, 0, 15 + days, hours, minutes).getTime()
const SEVEN_TWENTY = at(7, 20)

function world(on: On, options: WorldOptions = {}) {
  return sharedWorld(on, { now: NOW, ...options })
}

type W = ReturnType<typeof world>

async function schedule($: Engine, w: W, input: { startAt?: string; command?: string; cap?: number } = {}) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: SKILL, args: `at 7:20am ${input.command ?? 'write the teaser'}`, ...TYPED })
  await w.clock.settle()
  const started = await $.tool.call({ tool: START, goal: 'write the teaser: done when it is published', startAt: '07:20', ...input })
  await w.clock.settle()
  return started
}

const typed = ($: Engine, args: string) => $.command.run({ command: SKILL, args, ...TYPED })
const ranCommands = (w: W) => w.commands.filter(c => c.command !== SKILL)

test('a run scheduled for a clock time sends nothing to the model before it starts', async ($, on) => {
  const w = world(on)
  const started = await schedule($, w)

  expect(started).toMatchObject({ result: expect.stringContaining('Frogger starts this run at 7:20') })
  const refused = await request($, 't1')
  expect(w.requests).toEqual([])
  expect(refused.answer).toMatch(/Frogger starts this run at 7:20 AM\. Nothing runs until then/)
  expect(refused.answer).toMatch(/\/frogger now/)
  expect(w.aborted).toEqual(['t1'])
  expect(await $.tool.call({ tool: 'Read', file_path: '/x' })).toMatchObject({ deny: expect.stringContaining('7:20 AM') })
  expect(w.ran).toEqual([])
})

test('a scheduled run keeps the machine awake while it waits', async ($, on) => {
  const w = world(on)
  await schedule($, w)

  expect(w.started.map(t => t.command)).toEqual(['exec caffeinate -i -w $PPID'])
})

test('at its start time the run starts in usage window 1 with a prompt toward the goal', async ($, on) => {
  const w = world(on)
  await schedule($, w)

  await w.clock.set(SEVEN_TWENTY - 1)
  expect(w.submitted).toEqual([])
  await w.clock.set(SEVEN_TWENTY)

  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(/^Frogger started this run at 7:20 AM, in usage window 1 of 3\. Start the work: write the teaser/)
  expect((await request($, 't2')).answer).toBe('working')
})

test('a paired command is run by Frogger at the start time, as if the user typed it', async ($, on) => {
  const w = world(on)
  await schedule($, w, { command: '/pretend-this-matters more-than-anything a frogger teaser' })

  await w.clock.set(SEVEN_TWENTY)

  expect(ranCommands(w)).toEqual([{ command: 'pretend-this-matters', args: 'more-than-anything a frogger teaser' }])
  expect(w.submitted).toEqual([])
  expect(w.logs).toContain('Frogger started this run at 7:20 AM, in usage window 1 of 3.')
})

test("a plugin's skill is found by the name the user types", async ($, on) => {
  const w = world(on)
  await schedule($, w, { command: '/pk-implements 412' })

  await w.clock.set(SEVEN_TWENTY)

  expect(ranCommands(w)).toEqual([{ command: 'pagekeeper:pk-implements', args: '412' }])
})

test('a paired command the session has no such command for is refused when the run is set up', async ($, on) => {
  const w = world(on)
  const started = await schedule($, w, { command: '/no-such-skill go' })

  expect(started).toMatchObject({ deny: expect.stringContaining('/no-such-skill') })
  expect((await request($, 't1')).answer).toBe('working')
  expect(w.started).toEqual([])
})

test('a paired command with a run that starts at once is run by Frogger once the turn ends', async ($, on) => {
  const w = world(on)
  const started = await schedule($, w, { startAt: undefined, command: '/no-comments src/' })

  expect(started).toMatchObject({ result: expect.stringContaining("Don't run /no-comments yourself") })
  expect(ranCommands(w)).toEqual([{ command: 'no-comments', args: 'src/' }])
  expect(w.logs.filter(l => l.startsWith('Frogger started'))).toEqual([])
  expect((await request($, 't1')).answer).toBe('working')
})

test('/frogger off cancels a scheduled start', async ($, on) => {
  const w = world(on)
  await schedule($, w, { command: '/no-comments src/' })

  const off = await typed($, 'off')
  await w.clock.set(SEVEN_TWENTY + HOUR)

  expect(off).toMatchObject({ text: 'Frogger is off: the start at 7:20 AM is cancelled.' })
  expect(ranCommands(w)).toEqual([])
  expect(w.submitted).toEqual([])
  expect(w.stopped).toEqual(['b1'])
})

test('/frogger now starts a scheduled run at once, and only once', async ($, on) => {
  const w = world(on)
  await schedule($, w, { command: '/no-comments src/' })

  const now = await typed($, 'now')
  await w.clock.settle()
  await w.clock.set(SEVEN_TWENTY + MINUTE)

  expect(now).toMatchObject({ text: 'Frogger is starting the run now.' })
  expect(ranCommands(w)).toEqual([{ command: 'no-comments', args: 'src/' }])
})

test('/frogger now with no start waiting says so', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()

  expect(await typed($, 'now')).toMatchObject({ text: 'Frogger has no start waiting.' })
})

test('a run can start 5 minutes after the 5-hour usage window resets', async ($, on) => {
  const w = world(on)
  const reset = NOW + 2 * HOUR + 13 * MINUTE
  w.readings = [
    { kind: 'five_hour', percentUsed: 60, resetsAt: iso(reset) },
    { kind: 'seven_day', percentUsed: 10, resetsAt: iso(NOW + 100 * HOUR) },
  ]
  const started = await schedule($, w, { startAt: 'reset' })

  expect(started).toMatchObject({ result: expect.stringContaining('5:18 AM') })
  await w.clock.set(reset + 5 * MINUTE - 1)
  expect(w.submitted).toEqual([])
  await w.clock.set(reset + 5 * MINUTE)
  expect(w.submitted).toHaveLength(1)
})

test('a start at the reset is refused when the 5-hour usage window reports no reset', async ($, on) => {
  const w = world(on)
  w.readings = [{ kind: 'seven_day', percentUsed: 10, resetsAt: iso(NOW + 100 * HOUR) }]

  expect(await schedule($, w, { startAt: 'reset' })).toMatchObject({ deny: expect.stringContaining('reset') })
})

test('start times: a clock time, 12-hour or 24-hour, is its next occurrence; a date and minutes from now work', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const cases: [string, string][] = [
    ['07:20', 'at 7:20 AM.'],
    ['7:20am', 'at 7:20 AM.'],
    ['7:20 PM', 'at 7:20 PM.'],
    ['02:30', 'at Sat 2:30 AM.'],
    ['12:05am', 'at Sat 12:05 AM.'],
    ['2027-01-17 09:00', 'at Sun 9:00 AM.'],
    ['+90', 'at 4:30 AM.'],
  ]
  for (const [startAt, when] of cases) {
    const result = await $.tool.call({ tool: START, goal: 'g', startAt })
    expect([startAt, result]).toEqual([startAt, { result: expect.stringContaining(`Frogger starts this run ${when}`) }])
    await typed($, 'off')
  }
  expect(w.submitted).toEqual([])
})

test('start times Frogger refuses: unreadable, in the past, or more than 7 days off', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const startAt of ['tomorrow morning', '25:00', '7:61', '13:00pm', '2027-01-14 09:00', '2027-02-30 09:00', '+0', '2027-01-23 09:00']) {
    const result = await $.tool.call({ tool: START, goal: 'g', startAt })
    expect([startAt, result]).toEqual([startAt, { deny: expect.stringMatching(/start time/) }])
  }
  expect(w.started).toEqual([])
})

test('a restart while waiting keeps the start', async ($, on) => {
  const w = world(on)
  await schedule($, w, { command: '/no-comments src/' })

  w.forgetState()
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.set(SEVEN_TWENTY)

  expect(ranCommands(w)).toEqual([{ command: 'no-comments', args: 'src/' }])
})

test('a session closed overnight and opened within 6 hours of the start time starts late, and says so', async ($, on) => {
  const w = world(on)
  await schedule($, w)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } })
  w.forgetState()

  await w.clock.set(SEVEN_TWENTY + 2 * HOUR + 10 * MINUTE)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()

  expect(w.submitted).toHaveLength(1)
  expect(w.submitted[0]).toMatch(
    /^Frogger started this run at 9:30 AM, 2 hours 10 minutes late \(this machine slept or the session was closed\), in usage window 1 of 3/,
  )
})

test('a session opened more than 6 hours after its start time finds the run ended', async ($, on) => {
  const w = world(on)
  await schedule($, w)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } })
  w.forgetState()

  await w.clock.set(SEVEN_TWENTY + 7 * HOUR)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()

  expect(w.submitted).toEqual([])
  expect((await request($, 't1')).answer).toBe('working')
})

test('a low battery at the start time holds the run until the machine is plugged in, then starts it', async ($, on) => {
  const w = world(on)
  await schedule($, w, { command: '/no-comments src/' })

  w.battery = MAC.low
  await w.clock.set(SEVEN_TWENTY)
  expect(ranCommands(w)).toEqual([])
  expect((await request($, 't2')).answer).toMatch(/battery is below 10%/)

  w.battery = MAC.pluggedIn
  await w.clock.set(SEVEN_TWENTY + 3 * MINUTE)
  expect(ranCommands(w)).toEqual([{ command: 'no-comments', args: 'src/' }])
})

test('a usage window already at its stop when the run starts does not count as one of its usage windows', async ($, on) => {
  const w = world(on)
  await schedule($, w)
  await w.clock.set(SEVEN_TWENTY)

  const reset = SEVEN_TWENTY + HOUR
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(reset) }]
  expect((await request($, 't2')).answer).toMatch(
    /^Frogger paused this session before the run's work began: your 5-hour usage window was already at its stop when the run started\. This doesn't count/,
  )
  w.readings = [{ kind: 'five_hour', percentUsed: 0, resetsAt: iso(reset + 5 * HOUR) }]
  await w.clock.set(reset + 5 * MINUTE)

  expect(w.submitted.at(-1)).toMatch(/usage window 1 of 3/)
})

test('the wait does not count toward the cap: a run with a cap of 1 still gets its usage window', async ($, on) => {
  const w = world(on)
  await schedule($, w, { cap: 1 })
  await w.clock.set(SEVEN_TWENTY)

  expect(w.submitted[0]).toMatch(/usage window 1 of 1/)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`while a run waits for its start, the footer says when it starts (${surface})`, async ($, on) => {
    const w = world(on)
    await schedule($, w, { startAt: '02:30' })

    const ui = await $.ui.mount({ plugin: 'frogger', surface, component: 'SessionMode', props: { modes: [] } })
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    expect(texts.slice(texts.indexOf('Frogger')).join('')).toBe('Frogger starts at Sat 2:30 AM')
    await ui.unmount()
  })
}

test('a start whose wake was lost starts from a timer when someone types after its start time', async ($, on) => {
  const command = { name: 'no-comments', args: 'src/' }
  const pause = { until: SEVEN_TWENTY, windows: [], cause: 'scheduled' }
  const w = world(on, { now: SEVEN_TWENTY + 20 * MINUTE, earlierState: { run: { goal: 'g', pause, start: { command } } } })

  const refused = await request($, 't1')
  expect(refused.answer).toBe('Frogger is starting this run now.')
  expect(w.requests).toEqual([])
  await w.clock.settle()

  expect(ranCommands(w)).toEqual([{ command: 'no-comments', args: 'src/' }])
  expect(w.logs).toContain('Frogger started this run at 7:40 AM, 20 minutes late (this machine slept or the session was closed), in usage window 1 of 3.')
  expect((await request($, 't2')).answer).toBe('working')
})

test('a scheduled run with no paired command, held for the battery at its start, gets the start message once plugged in', async ($, on) => {
  const w = world(on)
  await schedule($, w)

  w.battery = MAC.low
  await w.clock.set(SEVEN_TWENTY)
  w.battery = MAC.pluggedIn
  await w.clock.set(SEVEN_TWENTY + 3 * MINUTE)

  expect(w.submitted).toEqual(['Frogger started this run: this machine is plugged in again. Start the work: write the teaser: done when it is published'])
})

test('a restart after the start time but before the paired command ran runs it then', async ($, on) => {
  const command = { name: 'no-comments', args: 'src/' }
  const w = world(on, { earlierState: { run: { goal: 'g', pause: null, start: { command } } } })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()

  expect(ranCommands(w)).toEqual([{ command: 'no-comments', args: 'src/' }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await w.clock.settle()
  expect(ranCommands(w)).toHaveLength(1)
})
