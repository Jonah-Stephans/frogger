import type { Engine, MockClock } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'
import { HOUR, iso, MAC, MINUTE, NOW, type Os, request, SKILL, TYPED, world, type World } from './world'

// Frogger 8 (dotfiles#101): a dead battery never ends a run in the middle of a write.

async function turnOn($: Engine, clock: MockClock) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: SKILL, args: 'ship issue 412', ...TYPED })
  await clock.settle()
  await $.tool.call({ tool: 'mcp__frogger__frogger_start', goal: 'ship issue 412: done when its PR is open' })
  await clock.settle()
}

test('on battery below 10%, Frogger pauses as at the hard stop: requests refused, the turn cancelled', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)

  w.battery = MAC.low
  await clock.advance(5 * MINUTE)
  const refused = await request($, 't1')
  const tool = await $.tool.call({ tool: 'Read', file_path: '/x' })

  expect(refused.answer).toMatch(/battery/)
  expect(refused.answer).toMatch(/plugged in/)
  expect(w.requests).toEqual([])
  expect(w.aborted).toEqual(['t1'])
  expect(tool.deny).toMatch(/plugged in/)
})

test('below 10% while charging, the run carries on', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)

  w.battery = MAC.lowCharging
  await clock.advance(5 * MINUTE)
  const answered = await request($, 't1')

  expect(w.batteryReads.length).toBeGreaterThan(0)
  expect(answered.answer).toBe('working')
  expect(w.requests).toEqual(['t1'])
})

test('a battery above 10% does not pause the run', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)

  w.battery = MAC.half
  await clock.advance(5 * MINUTE)
  await request($, 't1')

  expect(w.requests).toEqual(['t1'])
})

test('a battery that cannot be read counts as plugged in', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)

  w.battery = { fails: 'pmset: command not found' }
  await clock.advance(5 * MINUTE)
  await request($, 't1')

  expect(w.batteryReads.length).toBeGreaterThan(0)
  expect(w.requests).toEqual(['t1'])
})

test('a desktop Mac with no battery carries on', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)

  w.battery = "Now drawing from 'AC Power'\n"
  await clock.advance(5 * MINUTE)
  await request($, 't1')

  expect(w.requests).toEqual(['t1'])
})

test('while Frogger is off the battery is never read', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  w.battery = MAC.low
  await clock.advance(HOUR)
  await request($, 't1')

  expect(w.batteryReads).toEqual([])
  expect(w.requests).toEqual(['t1'])
})

test('a battery pause resumes once the machine is plugged in, and wakes the session', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)
  w.battery = MAC.low
  await clock.advance(5 * MINUTE)
  await request($, 't1')
  await clock.advance(HOUR)
  expect(w.submitted.filter(t => t.startsWith('Frogger'))).toEqual([])

  w.battery = MAC.lowCharging
  await clock.advance(5 * MINUTE)
  const answered = await request($, 't2')

  expect(w.submitted.at(-1)).toMatch(/^Frogger woke this session: this machine is plugged in again/)
  expect(w.submitted.at(-1)).toMatch(/usage window 1 of 3/)
  expect(w.submitted.at(-1)).toMatch(/ship issue 412/)
  expect(answered.answer).toBe('working')
  expect(w.requests).toEqual(['t2'])
})

test('a battery pause is not counted as a usage window, also in the last one', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__frogger__frogger_start', goal: 'ship issue 412', cap: 1 })
  await clock.settle()

  for (let i = 0; i < 2; i++) {
    w.battery = MAC.low
    await clock.advance(5 * MINUTE)
    expect((await request($, `low${i}`)).answer).toMatch(/battery/)
    w.battery = MAC.pluggedIn
    await clock.advance(5 * MINUTE)
  }

  expect(w.submitted.filter(t => t.includes('plugged in again'))).toHaveLength(2)
  expect(w.submitted.at(-1)).toMatch(/usage window 1 of 1/)
  expect((await request($, 't1')).answer).toBe('working')
})

test('unplugged for 24 hours, the run ends: keep-awake stops and nothing wakes the session', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)
  w.battery = MAC.low
  await clock.advance(5 * MINUTE)
  const pausedAt = await clock.now()
  await request($, 't1')

  await clock.set(pausedAt + 23 * HOUR)
  expect((await request($, 't2')).answer).toMatch(/battery/)
  await clock.set(pausedAt + 24 * HOUR)

  expect(w.logs.join('\n')).toMatch(/Frogger ended the run: this machine stayed unplugged for 24 hours/)
  expect(w.stopped).toEqual(['b1'])
  expect((await request($, 't3')).answer).toBe('working')
  expect(w.submitted.filter(t => t.startsWith('Frogger'))).toEqual([])
  const off = await $.command.run({ command: SKILL, args: 'off', ...TYPED })
  expect(off.text).toBe("Frogger isn't on.")
})

test('a machine asleep past the 24 hours ends the run as it wakes, before any request goes out', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)
  w.battery = MAC.low
  await clock.advance(5 * MINUTE)

  await clock.set(NOW + 30 * HOUR)

  expect(w.logs.join('\n')).toMatch(/Frogger ended the run/)
  expect(w.stopped).toEqual(['b1'])
})

// Linux: the uevent files of /sys/class/power_supply, one after another (a ThinkPad's, with a wireless mouse whose
// own battery is low).
const linux = (o: { acOnline: 0 | 1; status: string; capacity: number }) =>
  [
    'DEVTYPE=power_supply',
    'POWER_SUPPLY_NAME=AC',
    'POWER_SUPPLY_TYPE=Mains',
    `POWER_SUPPLY_ONLINE=${o.acOnline}`,
    'DEVTYPE=power_supply',
    'POWER_SUPPLY_NAME=BAT0',
    'POWER_SUPPLY_TYPE=Battery',
    `POWER_SUPPLY_STATUS=${o.status}`,
    'POWER_SUPPLY_PRESENT=1',
    'POWER_SUPPLY_TECHNOLOGY=Li-poly',
    'POWER_SUPPLY_CYCLE_COUNT=148',
    'POWER_SUPPLY_VOLTAGE_NOW=14850000',
    'POWER_SUPPLY_POWER_NOW=7350000',
    'POWER_SUPPLY_ENERGY_FULL_DESIGN=57000000',
    'POWER_SUPPLY_ENERGY_FULL=51230000',
    `POWER_SUPPLY_ENERGY_NOW=${Math.round(51230000 * o.capacity / 100)}`,
    `POWER_SUPPLY_CAPACITY=${o.capacity}`,
    'POWER_SUPPLY_CAPACITY_LEVEL=Normal',
    'POWER_SUPPLY_MODEL_NAME=5B10W13930',
    'POWER_SUPPLY_MANUFACTURER=SMP',
    'POWER_SUPPLY_NAME=hidpp_battery_0',
    'POWER_SUPPLY_TYPE=Battery',
    'POWER_SUPPLY_SCOPE=Device',
    'POWER_SUPPLY_STATUS=Discharging',
    'POWER_SUPPLY_CAPACITY=5',
    'POWER_SUPPLY_ONLINE=1',
    '',
  ].join('\n')

// Windows: the mod's PowerShell line printing GetSystemPowerStatus, with Windows' line ends.
const windows = (o: { line: string; percent: number; status: string }) =>
  `PowerLineStatus=${o.line}\r\nBatteryPercent=${o.percent}\r\nBatteryChargeStatus=${o.status}\r\n`

const OUTPUT: Record<Os, { low: string; lowCharging: string; above: string; none: string }> = {
  macos: { low: MAC.low, lowCharging: MAC.lowCharging, above: MAC.half, none: "Now drawing from 'AC Power'\n" },
  linux: {
    low: linux({ acOnline: 0, status: 'Discharging', capacity: 8 }),
    lowCharging: linux({ acOnline: 1, status: 'Charging', capacity: 8 }),
    // Just above 10%, with the mouse's 5% beside it, which isn't the machine's.
    above: linux({ acOnline: 0, status: 'Discharging', capacity: 12 }),
    none: '',
  },
  windows: {
    low: windows({ line: 'Offline', percent: 8, status: 'Low' }),
    lowCharging: windows({ line: 'Online', percent: 8, status: 'Low, Charging' }),
    above: windows({ line: 'Offline', percent: 12, status: 'Low' }),
    none: windows({ line: 'Online', percent: 25500, status: 'NoSystemBattery' }),
  },
}

// The program each system's battery command runs.
const PROGRAM: Record<Os, RegExp> = { macos: /^pmset$/, linux: /^sh$/, windows: /^powershell(\.exe)?$/ }

for (const os of ['macos', 'linux', 'windows'] as const) {
  test(`on ${os} the battery command's output decides the pause`, async ($, on) => {
    const w = world(on, { os })
    const clock = w.clock
    await turnOn($, clock)

    const answers: string[] = []
    for (const state of ['above', 'none', 'lowCharging', 'low'] as const) {
      w.battery = OUTPUT[os][state]
      await clock.advance(5 * MINUTE)
      answers.push((await request($, state)).answer)
    }

    expect(w.batteryReads.every(argv => PROGRAM[os].test(argv[0] ?? ''))).toBe(true)
    expect(answers.slice(0, 3)).toEqual(['working', 'working', 'working'])
    expect(answers[3]).toMatch(/battery is below 10%/)
  })
}

test('a wake at a usage reset on a low battery pauses for the battery instead, in the next usage window', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(NOW + HOUR) }]
  await request($, 't1')

  w.battery = MAC.low
  w.readings = []
  await clock.set(NOW + HOUR + 5 * MINUTE)

  expect(w.submitted.filter(t => t.startsWith('Frogger'))).toEqual([])
  expect((await request($, 't2')).answer).toMatch(/battery is below 10%/)
  w.battery = MAC.pluggedIn
  await clock.advance(5 * MINUTE)
  expect(w.submitted.at(-1)).toMatch(/plugged in again, and the run is in usage window 2 of 3/)
})

test("a sub-agent's requests are refused during a battery pause too", async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await turnOn($, clock)
  w.battery = MAC.low
  await clock.advance(5 * MINUTE)

  const refused = await request($, 't1', 'agent-1')

  expect(refused.answer).toMatch(/battery/)
  expect(w.requests).toEqual([])
})

// The run pauses for the battery in its second usage window (a wake at a usage reset finds the battery low), then the
// process restarts (the Desktop app updating): the session's state is gone, and the old battery check with it.
async function batteryPauseThenRestart($: Engine, w: World) {
  await turnOn($, w.clock)
  w.readings = [{ kind: 'five_hour', percentUsed: 97, resetsAt: iso(NOW + HOUR) }]
  await request($, 't0')
  w.battery = MAC.low
  w.readings = []
  await w.clock.set(NOW + HOUR + 5 * MINUTE)
  w.forgetState()
  await w.clock.advance(5 * MINUTE)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

test('after a restart mid battery pause, plugging in still wakes the session', async ($, on) => {
  const w = world(on)
  await batteryPauseThenRestart($, w)
  await w.clock.advance(10 * MINUTE)
  expect((await request($, 't1')).answer).toMatch(/battery/)

  w.battery = MAC.pluggedIn
  await w.clock.advance(5 * MINUTE)

  expect(w.submitted).toEqual([expect.stringMatching(/plugged in again, and the run is in usage window 2 of 3/)])
})

test('after a restart mid battery pause, the 24 hours still end the run, with no usage wake', async ($, on) => {
  const w = world(on)
  await batteryPauseThenRestart($, w)

  await w.clock.set(NOW + 26 * HOUR)

  expect(w.submitted).toEqual([])
  expect(w.logs.join('\n')).toMatch(/Frogger ended the run: this machine stayed unplugged/)
})

test('a run that ends at its cap reads the battery no more', async ($, on) => {
  const w = world(on)
  const clock = w.clock
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__frogger__frogger_start', goal: 'ship issue 412', cap: 1 })
  await clock.advance(MINUTE)
  w.readings = [{ kind: 'five_hour', percentUsed: 91, resetsAt: iso(NOW + HOUR) }]

  const shown = await $.turn.complete({ turnId: 't1', answer: 'done for now', durationMs: 1, isAborted: false, reason: 'answer' })
  const reads = w.batteryReads.length
  await clock.advance(HOUR)

  expect(shown.text).toMatch(/Frogger ended the run/)
  expect(reads).toBeGreaterThan(0)
  expect(w.batteryReads).toHaveLength(reads)
})
