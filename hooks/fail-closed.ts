import type { EngineInterface, SessionRateLimit } from 'claude-code'
import type { Pause, WindowKind } from '../types'

// Frogger fails closed (dotfiles#99): a gap in the usage readings, or a guard that throws, refuses the work rather
// than letting it spend. While Frogger is off none of this runs, so a failure there never blocks a session.

// How long a pause for unreadable usage lasts before Frogger wakes the session and reads the usage again. The
// wake itself spends nothing if the usage is still unreadable: the first request is refused before the model.
const LOOK_AGAIN_MS = 10 * 60_000

// The account's usage windows as the last response reported them, or null when Claude Code couldn't read them.
export async function readUsage($: EngineInterface): Promise<SessionRateLimit[] | null> {
  try {
    return (await $.session.usage()).rateLimits
  } catch {
    return null
  }
}

// The pause for usage Frogger couldn't read: it counts as over the hard stop, and Frogger looks again soon.
export const unreadablePause = (now: number): Pause => ({ until: now + LOOK_AGAIN_MS, windows: [], cause: 'unreadable' })

export const UNREADABLE_PAUSED_TEXT =
  `Frogger paused this session: it couldn't read your usage, so it counts your usage windows as at their stops. ` +
  `It looks again in ${LOOK_AGAIN_MS / 60_000} minutes and wakes the session by itself. Type /frogger off to carry on now.`

export const unreadableWakeText = (goal: string) =>
  `Frogger woke this session to read your usage again. Carry on toward the goal: ${goal}`

const GUARDED: readonly string[] = ['five_hour', 'seven_day'] satisfies WindowKind[]

// Why Frogger can't start on this account, or null when it can. An account that reports no 5-hour or weekly window
// (an API key, a gateway's spend limit) has nothing for Frogger to guard; by the time the agent starts a run the
// session has had a response, so a subscription has reported its windows.
export async function startRefusal($: EngineInterface): Promise<string | null> {
  const rateLimits = await readUsage($)
  if (rateLimits === null) {
    return (
      "Frogger didn't start: it couldn't read your usage, so it couldn't guard your limits. Tell the user, and " +
      'call frogger_start again in a few minutes.'
    )
  }
  if (rateLimits.some(w => GUARDED.includes(w.kind))) return null
  return (
    "Frogger can't start on this account: it reports no 5-hour or weekly usage window, so there is no limit for " +
    'Frogger to guard. An API key or a gateway account has none; Frogger works on a Claude subscription. Tell the ' +
    'user Frogger is off and why, and ask whether to do the work without it.'
  )
}
