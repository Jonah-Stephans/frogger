import type { EngineInterface, SessionRateLimit } from 'claude-code'
import { readUsage } from './fail-closed'

// The account's usage, shared by every Frogger session on this machine (dotfiles#98). Each session's readings come
// from its own last API response, so one that has been quiet holds older numbers than one that is working. Every
// session with a run on keeps the newest readings it knows in the store, and reads the others' there, so two
// sessions stop on the same numbers and pause together.

const KEY = 'readings'

const resetOf = (w: SessionRateLimit) => (w.resetsAt === undefined ? -Infinity : Date.parse(w.resetsAt))

// The newer of two readings of one usage window: the one in the later window, and within one window the higher,
// as usage only grows until the reset.
const newer = (a: SessionRateLimit, b: SessionRateLimit) =>
  resetOf(a) !== resetOf(b) ? (resetOf(a) > resetOf(b) ? a : b) : a.percentUsed >= b.percentUsed ? a : b

const isReading = (v: unknown): v is SessionRateLimit =>
  typeof v === 'object' && v !== null && typeof (v as SessionRateLimit).kind === 'string' && typeof (v as SessionRateLimit).percentUsed === 'number'

// The account's readings: this session's and the ones other sessions kept, the newest of each usage window, leaving
// out any whose reset has passed; null when this session's usage can't be read (hooks/fail-closed.ts). A store that
// can't be read or written leaves this session's own readings.
export async function accountReadings($: EngineInterface): Promise<SessionRateLimit[] | null> {
  const [rateLimits, kept, now] = await Promise.all([readUsage($), $.store.get(KEY).catch(() => undefined), $.clock.now()])
  if (rateLimits === null) return null
  const byKind = new Map<string, SessionRateLimit>()
  for (const w of [...rateLimits, ...(Array.isArray(kept) ? kept.filter(isReading) : [])]) {
    if (w.resetsAt !== undefined && resetOf(w) <= now) continue
    const held = byKind.get(w.kind)
    byKind.set(w.kind, held === undefined ? w : newer(held, w))
  }
  const readings = [...byKind.values()]
  await $.store.set(KEY, readings).catch(() => undefined)
  return readings
}
