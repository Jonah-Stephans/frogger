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

export async function keepRun($: EngineInterface, run: Run | null) {
  await $.state.set(RUN, run)
  if (storeKey === undefined) return
  try {
    await (run === null ? $.store.delete(storeKey) : $.store.set(storeKey, run))
  } catch (error) {
    $.ui.log(`frogger: the run was not saved for a restart: ${String(error)}`)
  }
}

// At session.start: the run in the session's state, or else the one this session kept before a restart.
export async function takeBackRun($: EngineInterface): Promise<Run | null> {
  storeKey = await $.session.id().then(
    id => `run:${id}`,
    () => undefined,
  )
  const { value = null } = await $.state.get(RUN)
  if (value !== null || storeKey === undefined) return value
  const kept = await $.store.get(storeKey)
  if (!isRun(kept)) return null
  await $.state.set(RUN, kept)
  return kept
}

const isRun = (value: unknown): value is Run =>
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
