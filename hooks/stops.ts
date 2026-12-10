import type { EngineInterface, SessionRateLimit } from 'claude-code'
import type { WindowKind } from '../types'
import { accountReadings } from './account'

// The two stops on each usage window (dotfiles#94). At the soft stop new work stops at a clean point
// (hooks/subagents.ts, hooks/windows.ts); at the hard stop every model request is refused (hooks/register.ts).

export type Which = 'soft' | 'hard'

const STOPS: Record<Which, Record<WindowKind, number>> = {
  soft: { five_hour: 90, seven_day: 95 },
  hard: { five_hour: 95, seven_day: 98 },
}

// For a hand run (docs/checks.md): `FROGGER_TEST_SOFT_THRESHOLDS` or `FROGGER_TEST_THRESHOLDS` set to
// `<5-hour>,<weekly>` in the session's environment replaces that stop. (`$.env.get` takes a literal name, so the
// mod's environment can be listed.)
async function stopsOf($: EngineInterface, which: Which): Promise<Record<WindowKind, number>> {
  const text = which === 'soft' ? await $.env.get('FROGGER_TEST_SOFT_THRESHOLDS') : await $.env.get('FROGGER_TEST_THRESHOLDS')
  const [fiveHour = NaN, weekly = NaN] = (text ?? '').split(',').map(Number)
  if (!Number.isFinite(fiveHour) || !Number.isFinite(weekly)) return STOPS[which]
  return { five_hour: fiveHour, seven_day: weekly }
}

const isGuarded = (w: SessionRateLimit): w is SessionRateLimit & { kind: WindowKind } => w.kind in STOPS.hard

// A usage window at or past a stop, with when it resets (undefined when it reports no reset).
export type Over = { kind: WindowKind; resetsAt?: number }

// What the usage says about a stop now: the usage windows at or past it, or that the usage couldn't be read.
export type StopReading = { isReadable: true; over: Over[] } | { isReadable: false }

export const UNREADABLE: StopReading = { isReadable: false }

// The usage windows at or past a stop now. A window whose reset time has passed counts as reset: Claude Code drops it
// from the readings then, and a stale reading must not hold a run that is free to go.
export async function readStop($: EngineInterface, which: Which): Promise<StopReading> {
  const now = await $.clock.now()
  const rateLimits = await accountReadings($)
  if (rateLimits === null) return UNREADABLE
  const stops = await stopsOf($, which)
  const over = rateLimits
    .filter(isGuarded)
    .map(w => ({ kind: w.kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt ? Date.parse(w.resetsAt) : undefined }))
    .filter(w => w.percentUsed >= stops[w.kind] && !(w.resetsAt !== undefined && w.resetsAt <= now))
    .map(({ kind, resetsAt }) => ({ kind, resetsAt }))
  return { isReadable: true, over }
}

// The usage windows at or past a stop now; throws when the usage can't be read.
export async function overStop($: EngineInterface, which: Which): Promise<Over[]> {
  const reading = await readStop($, which)
  if (!reading.isReadable) throw new Error("Frogger couldn't read the usage")
  return reading.over
}
