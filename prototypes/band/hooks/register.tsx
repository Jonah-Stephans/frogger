import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { BandState } from '../types'

// THROWAWAY (Frogger 2, dotfiles#95): the Frogger band with fake data, so Jonah can decide whether it ships.
// It cycles through every state, five seconds each, keyed to the wall clock so a screenshot can be timed.
// `/frogger-band <state>` holds one state; `/frogger-band cycle` goes back to cycling. Delete once decided.

const PLUGIN = 'frogger-band-prototype'
const STATES: readonly BandState[] = ['working', 'wrapping', 'paused', 'plugged', 'warning']
const STEP_MS = 5_000

const now = atom({ plugin: 'frogger-band-prototype', key: 'now' } as const, 0)
const pinned = atom({ plugin: 'frogger-band-prototype', key: 'pinned' } as const, null as BandState | null)

type Part = { text: string; color?: 'success' | 'warning'; bold?: boolean }

function words(state: BandState): Part[] {
  const name: Part = { text: 'Frogger', color: 'success', bold: true }
  switch (state) {
    case 'working':
      return [name, { text: ' working, usage window 1 of 3' }]
    case 'wrapping':
      return [name, { text: ' wrapping up, usage window 1 of 3' }]
    case 'paused':
      return [name, { text: ' paused until 3:40 PM, then usage window 2 of 3' }]
    case 'plugged':
      return [name, { text: ' paused until plugged in' }]
    case 'warning':
      return [name, { text: " working, usage window 1 of 3, can't keep this Mac awake", color: 'warning' }]
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({
      name: 'frogger-band',
      description: 'Frogger band prototype: hold one state, or cycle',
      argumentHint: STATES.join('|') + '|cycle',
    })
    $.clock.every(1_000, async () => {
      const t = await $.clock.now()
      await update($, now, () => t)
    })
    return result
  })

  on('command.run', { command: 'frogger-band' }, async ($, e) => {
    const arg = e.args.trim() as BandState | 'cycle'
    const state = (STATES as readonly string[]).includes(arg) ? (arg as BandState) : null
    await update($, pinned, () => state)
    return { text: state ? `Band holds "${state}".` : 'Band cycles through every state.' }
  })

  // No rows of its own: a label at the right of the prompt footer, after the engine's own mode labels ("focus",
  // "memory paused"), which keep their drawing. Terminal and Desktop, with no other mod needed.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const t = await read($, now)
    const state = (await read($, pinned)) ?? STATES[Math.floor(t / STEP_MS) % STATES.length] ?? 'working'
    const engine = await next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box>
        {e.props.modes.length > 0 ? engine : null}
        {e.props.modes.length > 0 ? <Text dimColor> & </Text> : null}
        {words(state).map(p => (
          <Text color={p.color} bold={p.bold} dimColor={p.color === undefined}>
            {p.text}
          </Text>
        ))}
      </Box>
    )
  })
}
