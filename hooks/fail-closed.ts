import type { EngineInterface, SessionRateLimit } from 'claude-code'
import type { Pause } from '../types'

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
