import type { Engine, MockClock } from 'claude-code/testing'
import type { On, SessionRateLimit } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// Frogger 8 (dotfiles#101): a dead battery never ends a run in the middle of a write.

const NOW = 1_800_000_000_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const SKILL = 'frogger:frogger'
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as const
const MAC_MARKER = '/System/Library/CoreServices/SystemVersion.plist'

const iso = (ms: number) => new Date(ms).toISOString()

type Os = 'macos' | 'linux' | 'windows'

// What each system's battery command prints. macOS: `pmset -g batt` (the plugged-in one as this Mac printed it,
// 2026-12-09).
const MAC = {
  low: "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=7340131)\t8%; discharging; 0:21 remaining present: true\n",
  half: "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=7340131)\t52%; discharging; 3:10 remaining present: true\n",
  lowCharging: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=7340131)\t8%; charging; 2:05 remaining present: true\n",
  pluggedIn: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=7340131)\t71%; charging; 0:59 remaining present: true\n",
}

// Stands for the engine and the machine beneath the mod. `os` is the machine; `battery` what its battery command
// prints (or `{ fails }`: the command can't run), `batteryReads` the commands the mod ran. `requests` are the
// model requests that reached the model, `aborted` the turns the mod cancelled, `submitted` the prompts it sent,
// `started`/`stopped` the keep-awake tasks.
function world(on: On, os: Os = 'macos', earlier?: { run: unknown }) {
  const w = {
    readings: [
      { kind: 'five_hour', percentUsed: 10, resetsAt: iso(NOW + 4 * HOUR) },
      { kind: 'seven_day', percentUsed: 10, resetsAt: iso(NOW + 100 * HOUR) },
    ] as SessionRateLimit[],
    battery: MAC.pluggedIn as string | { fails: string },
    batteryReads: [] as string[][],
    requests: [] as string[],
    aborted: [] as string[],
    submitted: [] as string[],
    started: [] as string[],
    stopped: [] as string[],
    logs: [] as string[],
  }
  mock.env(on, os === 'windows' ? { OS: 'Windows_NT' } : {})
  on('fs.exists', (_, e) => ({ value: os === 'macos' && e.path === MAC_MARKER }))
  mock.store(on)
  on('session.id', () => ({ value: 's1' }))
  // `earlier`: the run an earlier load of the mod left in the session's state (a reload), read until the mod writes.
  let isRunWritten = earlier === undefined
  on('state.get', (_, e, next) =>
    !isRunWritten && e.key === 'run' ? { value: { value: earlier?.run, version: 1 } } : next(e),
  )
  on('state.set', (_, e, next) => {
    if (e.key === 'run') isRunWritten = true
    return next(e)
  })
  on('process.run', (_, e) => {
    w.batteryReads.push([...e.argv])
    if (typeof w.battery !== 'string') return { deny: w.battery.fails }
    return { value: { exitCode: 0, stdout: w.battery, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('agent.list', () => ({ value: [] }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__frogger__${e.name}` } }))
  on('command.run', () => ({ text: '' }))
  on('ui.log', (_, e) => {
    w.logs.push(e.text)
    return { value: undefined }
  })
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
  on('tool.check', (_, e) => ({ decision: e.tool === 'Bash' ? ('ask' as const) : ('allow' as const) }))
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    const taskId = `b${w.started.length + 1}`
    w.started.push(taskId)
    return { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: e.run_in_background ? taskId : undefined } }
  })
  on('tool.call', { tool: 'TaskStop' }, (_, e) => {
    w.stopped.push(e.task_id ?? '')
    return { result: { message: 'stopped', task_id: e.task_id ?? '', task_type: 'local_bash' } }
  })
  on('tool.call', () => ({ result: 'ran' }))
  return w
}

async function request($: Engine, turnId: string, agentId?: string) {
  const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1, ...(agentId ? { agentId } : {}) })
  for (;;) {
    const item = await stream.next()
    if (item.done) return item.value
  }
}

async function turnOn($: Engine, clock: MockClock) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: SKILL, args: 'ship issue 412', ...TYPED })
  await clock.settle()
  await $.tool.call({ tool: 'mcp__frogger__frogger_start', goal: 'ship issue 412: done when its PR is open' })
  await clock.settle()
}

test('on battery below 10%, Frogger pauses as at the hard stop: requests refused, the turn cancelled', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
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
  const clock = mock.clock(on, { now: NOW })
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
  const clock = mock.clock(on, { now: NOW })
  await turnOn($, clock)

  w.battery = MAC.half
  await clock.advance(5 * MINUTE)
  await request($, 't1')

  expect(w.requests).toEqual(['t1'])
})

test('a battery that cannot be read counts as plugged in', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await turnOn($, clock)

  w.battery = { fails: 'pmset: command not found' }
  await clock.advance(5 * MINUTE)
  await request($, 't1')

  expect(w.batteryReads.length).toBeGreaterThan(0)
  expect(w.requests).toEqual(['t1'])
})

test('a desktop Mac with no battery carries on', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await turnOn($, clock)

  w.battery = "Now drawing from 'AC Power'\n"
  await clock.advance(5 * MINUTE)
  await request($, 't1')

  expect(w.requests).toEqual(['t1'])
})

test('while Frogger is off the battery is never read', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  w.battery = MAC.low
  await clock.advance(HOUR)
  await request($, 't1')

  expect(w.batteryReads).toEqual([])
  expect(w.requests).toEqual(['t1'])
})

test('a battery pause resumes once the machine is plugged in, and wakes the session', async ($, on) => {
  const w = world(on)
  const clock = mock.clock(on, { now: NOW })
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
  const clock = mock.clock(on, { now: NOW })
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
  const clock = mock.clock(on, { now: NOW })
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
  const clock = mock.clock(on, { now: NOW })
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
    const w = world(on, os)
    const clock = mock.clock(on, { now: NOW })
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
  const clock = mock.clock(on, { now: NOW })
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
  const clock = mock.clock(on, { now: NOW })
  await turnOn($, clock)
  w.battery = MAC.low
  await clock.advance(5 * MINUTE)

  const refused = await request($, 't1', 'agent-1')

  expect(refused.answer).toMatch(/battery/)
  expect(w.requests).toEqual([])
})

// A run an earlier load of the mod left paused for the battery, 20 hours ago.
const batteryPausedRun = {
  goal: 'ship issue 412',
  pause: { until: NOW + 4 * HOUR, windows: [], cause: 'battery' },
  window: 2,
  cap: 3,
}

test('after a reload mid battery pause, plugging in still wakes the session', async ($, on) => {
  const w = world(on, 'macos', { run: batteryPausedRun })
  const clock = mock.clock(on, { now: NOW })
  w.battery = MAC.low
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(10 * MINUTE)
  expect((await request($, 't1')).answer).toMatch(/battery/)

  w.battery = MAC.pluggedIn
  await clock.advance(5 * MINUTE)

  expect(w.submitted).toEqual([expect.stringMatching(/plugged in again, and the run is in usage window 2 of 3/)])
})

test('after a reload mid battery pause, the 24 hours still end the run, with no usage wake', async ($, on) => {
  const w = world(on, 'macos', { run: batteryPausedRun })
  const clock = mock.clock(on, { now: NOW })
  w.battery = MAC.low
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await clock.set(NOW + 5 * HOUR)

  expect(w.submitted).toEqual([])
  expect(w.logs.join('\n')).toMatch(/Frogger ended the run: this machine stayed unplugged/)
})
