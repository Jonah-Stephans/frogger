import type { EngineInterface, Timer } from 'claude-code'
import type { Run } from '../types'
import { stopKeepAwake } from './keep-awake'
import { resetSubagents } from './subagents'

// The run (types/index.d.ts): read here and written only through `keepRun`.
//
// Where a run is kept (dotfiles#99). `$.state` outlives a reload of the mod but not a restart of the session's
// process, as when the Desktop app restarts itself to update. So every write of the run also goes to `$.store`,
// under the session's id, and a session that starts with no run in its state takes it back from there.

const RUN = { plugin: 'frogger', key: 'run' } as const

// The run, or null while Frogger is off. Read while drawing, it redraws the band whenever the run changes.
export async function getRun($: EngineInterface): Promise<Run | null> {
  const { value = null } = await $.state.get(RUN)
  isKnownOn = value !== null
  return value
}

// Whether a run was on at the last read of the run state. A guard's `.catch` falls back on it when the state
// itself can't be read; until a read says a run is on, a failed guard lets the call go, so it never blocks a
// session with Frogger off.
let isKnownOn = false

export async function isRunOn($: EngineInterface) {
  try {
    return (await getRun($)) !== null
  } catch {
    return isKnownOn
  }
}

// The session the store's copy belongs to; learnt at session.start, which a reload and a restart both run.
let storeKey: string | undefined

// How long after the later of a saved run's planned wake and its last save (the session's close) a session may come
// back and take the run up again (docs/decisions.md). Past it the run is over.
const KEEP_FOR_MS = 6 * 60 * 60_000

// The store's copy: the run, and when it was saved.
type KeptRun = Run & { savedAt?: number }

// Writes the run to the session's state and, with the time, to the store for a restart (or deletes it there).
export async function keepRun($: EngineInterface, run: Run | null) {
  await $.state.set(RUN, run)
  if (storeKey === undefined) return
  try {
    await (run === null ? $.store.delete(storeKey) : $.store.set(storeKey, { ...run, savedAt: await $.clock.now() }))
  } catch (error) {
    $.ui.log(`frogger: the run was not saved for a restart: ${String(error)}`)
  }
}

// At session.end: the run is saved once more, so its 6 hours count from the close.
export async function keepRunAtClose($: EngineInterface) {
  const run = await getRun($)
  if (run !== null) await keepRun($, run)
}

// Whether a saved run is past its 6 hours: counted from the later of its pause's planned wake (a battery pause's
// `until` is the run's end, not a wake, so it counts from the save) and its last save. A copy an older Frogger saved
// has no save time and counts from its wake alone.
function isStale(kept: KeptRun, now: number) {
  const wake = kept.pause !== null && kept.pause.cause !== 'battery' ? kept.pause.until : -Infinity
  return now > Math.max(wake, kept.savedAt ?? -Infinity) + KEEP_FOR_MS
}

const STALE_TEXT =
  'Frogger ended the run: this session came back more than 6 hours after its run would have gone on. Nothing will ' +
  'wake it. Start Frogger again to carry on.'

// At session.start: the run in the session's state (a reload), or else the one this session kept before a restart or
// a close, if it came back in time; one past its 6 hours is ended (no wake, no prompt). Other sessions' saved runs
// past their 6 hours are deleted on the way.
export async function takeBackRun($: EngineInterface): Promise<Run | null> {
  storeKey = await $.session.id().then(
    id => `run:${id}`,
    () => undefined,
  )
  const now = await $.clock.now()
  await dropStaleRuns($, now).catch(error => $.ui.log(`frogger: old saved runs were not cleared: ${String(error)}`))
  const { value = null } = await $.state.get(RUN)
  if (value !== null || storeKey === undefined) return value
  const kept = await $.store.get(storeKey)
  if (!isRun(kept)) return null
  if (isStale(kept, now)) {
    await endRun($)
    $.ui.log(STALE_TEXT)
    return null
  }
  const { savedAt: _, ...run } = kept
  await $.state.set(RUN, run)
  return run
}

// Deletes the saved runs of other sessions that are past their 6 hours, so the store doesn't keep runs nobody resumes.
async function dropStaleRuns($: EngineInterface, now: number) {
  for (const key of await $.store.keys()) {
    if (!key.startsWith('run:') || key === storeKey) continue
    const kept = await $.store.get(key)
    if (isRun(kept) && isStale(kept, now)) await $.store.delete(key)
  }
}

const isRun = (value: unknown): value is KeptRun =>
  typeof value === 'object' && value !== null && typeof (value as Run).goal === 'string' && 'pause' in value

// The run's timers: the wake (hooks/register.ts) and the battery check (hooks/battery.ts). They live here so that the
// run's one end cancels both. A module reload drops them; the run in state outlives it.
type RunTimer = 'wake' | 'battery'
const timers: Partial<Record<RunTimer, Timer>> = {}

export const runTimer = (name: RunTimer) => timers[name]

export function setRunTimer(name: RunTimer, timer: Timer | undefined) {
  timers[name] = timer
}

export function cancelRunTimer(name: RunTimer) {
  timers[name]?.cancel()
  timers[name] = undefined
}

// Ends the run, however it ends (frogger_done, /frogger off, the cap, 24 hours unplugged): its wake and battery check
// cancelled, the run cleared from state and store, the sub-agent notes forgotten and keep-awake stopped.
export async function endRun($: EngineInterface) {
  cancelRunTimer('wake')
  cancelRunTimer('battery')
  await keepRun($, null)
  await resetSubagents($)
  await stopKeepAwake($)
}
