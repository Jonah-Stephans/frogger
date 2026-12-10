import type { EngineInterface, Timer } from 'claude-code'
import type { Pause, Run } from '../types'
import { os, stopKeepAwake, type Os } from './keep-awake'
import { keepRun } from './kept-run'
import { resetSubagents, wakeCutOffs } from './subagents'
import { windowText } from './windows'

// A dead battery never ends a run in the middle of a write (dotfiles#101). While a run is on, Frogger reads the
// battery every few minutes with a one-off command. On battery below 10% the run pauses as at the hard stop, until
// the machine is plugged in; a battery pause ends no usage window. Unplugged for 24 hours, the run ends. A battery
// that can't be read (a desktop, a command that fails) counts as plugged in.

const RUN = { plugin: 'frogger', key: 'run' } as const

const LOW_PERCENT = 10
const CHECK_MS = 3 * 60_000
const UNPLUGGED_MS = 24 * 60 * 60_000

type Power = { percent: number; isOnBattery: boolean }

// One-off commands that print the battery's charge and whether the machine runs on it. Run by argv, no shell.
const COMMAND: Record<Os, string[]> = {
  macos: ['pmset', '-g', 'batt'],
  linux: ['sh', '-c', 'cat /sys/class/power_supply/*/uevent'],
  // GetSystemPowerStatus, printed as key=value with a whole percent, so the output doesn't depend on the locale.
  windows: [
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    'Add-Type -AssemblyName System.Windows.Forms; $p = [System.Windows.Forms.SystemInformation]::PowerStatus; ' +
      "'PowerLineStatus=' + $p.PowerLineStatus; 'BatteryPercent=' + [int]($p.BatteryLifePercent * 100); " +
      "'BatteryChargeStatus=' + $p.BatteryChargeStatus",
  ],
}

// `pmset -g batt`: "Now drawing from 'Battery Power'" then " -InternalBattery-0 (id=…)\t8%; discharging; …".
function parseMac(out: string): Power | null {
  const source = /Now drawing from '([^']+)'/.exec(out)?.[1]
  const percent = /\t(\d+)%;/.exec(out)?.[1]
  if (source === undefined || percent === undefined) return null
  return { percent: Number(percent), isOnBattery: source !== 'AC Power' }
}

// The uevent files of /sys/class/power_supply, one after another: each a block of POWER_SUPPLY_KEY=value lines
// starting with POWER_SUPPLY_NAME. A peripheral's battery (a mouse's: SCOPE=Device) isn't the machine's.
function parseLinux(out: string): Power | null {
  const supplies: Record<string, string>[] = []
  for (const line of out.split('\n')) {
    const match = /^POWER_SUPPLY_([A-Z_]+)=(.*)$/.exec(line.trim())
    if (match === null) continue
    const [, key = '', value = ''] = match
    if (key === 'NAME' || supplies.length === 0) supplies.push({})
    supplies[supplies.length - 1]![key] = value
  }
  const batteries = supplies.filter(s => s.TYPE === 'Battery' && s.SCOPE !== 'Device' && s.CAPACITY !== undefined)
  if (batteries.length === 0) return null
  const isPluggedIn = supplies.some(s => s.TYPE !== 'Battery' && s.ONLINE === '1')
  const percent = Math.round(batteries.reduce((sum, b) => sum + Number(b.CAPACITY), 0) / batteries.length)
  if (!Number.isFinite(percent)) return null
  return { percent, isOnBattery: !isPluggedIn && batteries.some(b => b.STATUS === 'Discharging') }
}

// Windows' key=value lines from COMMAND.windows. No battery: BatteryChargeStatus NoSystemBattery, percent 25500.
function parseWindows(out: string): Power | null {
  const field = (key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(out)?.[1]?.trim()
  const line = field('PowerLineStatus')
  const percent = Number(field('BatteryPercent'))
  if (line === undefined || (field('BatteryChargeStatus') ?? '').includes('NoSystemBattery')) return null
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return null
  return { percent, isOnBattery: line === 'Offline' }
}

const PARSE: Record<Os, (out: string) => Power | null> = { macos: parseMac, linux: parseLinux, windows: parseWindows }

// The battery now, or null when it can't be read: no battery, or the command failed.
async function readPower($: EngineInterface): Promise<Power | null> {
  try {
    // For a hand run: `FROGGER_TEST_BATTERY=<percent>` reads as on battery at that charge.
    const test = Number((await $.env.get('FROGGER_TEST_BATTERY')) ?? NaN)
    if (Number.isFinite(test)) return { percent: test, isOnBattery: true }
    const system = await os($)
    const result = await $.process.run(COMMAND[system], { timeoutMs: 20_000 })
    return typeof result?.stdout === 'string' ? PARSE[system](result.stdout) : null
  } catch {
    return null
  }
}

const isLow = (power: Power | null) => power !== null && power.isOnBattery && power.percent < LOW_PERCENT

const batteryPause = (now: number): Pause => ({ until: now + UNPLUGGED_MS, windows: [], cause: 'battery' })

// Whether a pause holds the run now. A battery pause holds until the battery check lifts it (plugged in) or ends the
// run (its `until`, 24 hours unplugged): never by the clock alone, so a request that comes before the check can't
// slip through.
export const isInForce = (pause: Pause | null, now: number) =>
  pause !== null && (now < pause.until || pause.cause === 'battery')

export const BATTERY_PAUSED_TEXT =
  `Frogger paused this session: the battery is below ${LOW_PERCENT}% and this machine isn't plugged in. Frogger ` +
  'wakes the session by itself once it is plugged in; if it stays unplugged for 24 hours, the run ends. Type ' +
  '/frogger off to carry on now.'

const UNPLUGGED_END_TEXT =
  'Frogger ended the run: this machine stayed unplugged for 24 hours with its battery low. Nothing will wake this ' +
  'session.'

const pluggedInText = (run: Run) =>
  `Frogger woke this session: this machine is plugged in again, and the run is in ${windowText(run)}. Carry on ` +
  `toward the goal: ${run.goal}`

export const BATTERY_TOOL_DENY =
  'Frogger has paused this session until this machine is plugged in, and wakes it by itself then.'

async function getRun($: EngineInterface): Promise<Run | null> {
  const { value = null } = await $.state.get(RUN)
  return value
}

// At a wake from a usage pause: on a low battery the run goes from that pause into a battery pause (in the usage
// window the wake moved it to) rather than back to work. Resolves to whether it did; the caller wakes the session
// if not.
export async function holdForBattery($: EngineInterface, run: Run): Promise<boolean> {
  if (!isLow(await readPower($))) return false
  await keepRun($, { ...run, pause: batteryPause(await $.clock.now()) })
  return true
}

let checkTimer: Timer | undefined

// Reads the battery now and then every few minutes, for as long as a run is on. At a run's start, and at a
// session's start (a reload drops the timer) while a run is on.
export function startBatteryCheck($: EngineInterface) {
  stopBatteryCheck()
  checkTimer = $.clock.after(0, () => void check($))
}

export function stopBatteryCheck() {
  checkTimer?.cancel()
  checkTimer = undefined
}

async function check($: EngineInterface) {
  checkTimer = undefined
  let wait = CHECK_MS
  try {
    if ((await getRun($)) === null) return
    const power = await readPower($)
    const run = await getRun($)
    if (run === null) return
    const now = await $.clock.now()
    if (run.pause?.cause === 'battery') {
      if (power === null || !power.isOnBattery) await resume($, run)
      else if (now >= run.pause.until) return await endUnplugged($)
      else wait = Math.min(CHECK_MS, run.pause.until - now)
    } else if (run.pause === null && isLow(power)) {
      // Only a run with no pause pauses for the battery: one waiting for a usage window checks it at its wake.
      await keepRun($, { ...run, pause: batteryPause(now) })
    }
  } catch (error) {
    $.ui.log(`frogger: the battery check failed: ${String(error)}`)
  }
  if (checkTimer === undefined) checkTimer = $.clock.after(wait, () => void check($))
}

// Plugged in (or the battery can't be read any more): the run goes on in the usage window it was in.
async function resume($: EngineInterface, run: Run) {
  const next = { ...run, pause: null }
  await keepRun($, next)
  await $.prompt.submit({ text: pluggedInText(next) + (await wakeCutOffs($)) })
}

// 24 hours unplugged: the run ends, as `/frogger off` ends it. A battery pause arms no usage wake to cancel.
async function endUnplugged($: EngineInterface) {
  await keepRun($, null)
  await resetSubagents($)
  await stopKeepAwake($)
  $.ui.log(UNPLUGGED_END_TEXT)
}
