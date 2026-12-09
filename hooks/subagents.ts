import type { EngineInterface, SessionRateLimit, ToolCallInput } from 'claude-code'
import type { WindowKind } from '../types'

// The soft stop (dotfiles#97): near a limit Frogger stops new work at a clean point between sub-agents. New
// sub-agents are refused, the ones running keep going, and a main agent with none running is told once.

const RUN = { plugin: 'frogger', key: 'run' } as const

const SOFT_STOP: Record<WindowKind, number> = { five_hour: 90, seven_day: 95 }

const WINDOW_NAME: Record<WindowKind, string> = { five_hour: '5-hour', seven_day: 'weekly' }

const isGuarded = (w: SessionRateLimit): w is SessionRateLimit & { kind: WindowKind } => w.kind in SOFT_STOP

// The windows at or past their soft stop now. A reading whose reset has passed counts as reset, as at the hard stop.
async function overSoftStops($: EngineInterface): Promise<WindowKind[]> {
  const now = await $.clock.now()
  const { rateLimits } = await $.session.usage()
  return rateLimits
    .filter(isGuarded)
    .filter(w => w.percentUsed >= SOFT_STOP[w.kind] && !(w.resetsAt && Date.parse(w.resetsAt) <= now))
    .map(w => w.kind)
}

function softStopText(kinds: WindowKind[]) {
  const names = kinds.map(k => WINDOW_NAME[k]).join(' and ')
  const window = kinds.length > 1 ? `${names} usage windows are` : `${names} usage window is`
  return (
    `Frogger: your ${window} nearly used up, so stop at a clean point. Start no new work and launch no new ` +
    'sub-agents. Let the sub-agents already running finish, then end your turn. Frogger pauses the session and ' +
    'wakes it when the usage window reopens, and the work carries on from there.'
  )
}

// What the soft stop says to a tool call, or undefined to let it run. Asked by the tool-call guard while a run is
// on and not paused.
export async function softStop($: EngineInterface, e: ToolCallInput): Promise<string | undefined> {
  if (e.tool !== 'Agent') return undefined
  const over = await overSoftStops($)
  return over.length === 0 ? undefined : softStopText(over)
}
