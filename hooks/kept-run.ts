import type { EngineInterface } from 'claude-code'
import type { Run } from '../types'

// Where a run is kept (dotfiles#99). `$.state` outlives a reload of the mod but not a restart of the session's
// process, as when the Desktop app restarts itself to update. So every write of the run also goes to `$.store`,
// under the session's id, and a session that starts with no run in its state takes it back from there.

const RUN = { plugin: 'frogger', key: 'run' } as const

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
