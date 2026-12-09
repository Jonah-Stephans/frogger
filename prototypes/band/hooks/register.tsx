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
      return [name, { text: ' working, window 1 of 3' }]
    case 'wrapping':
      return [name, { text: ' wrapping up before the 5-hour limit, window 1 of 3' }]
    case 'paused':
      return [name, { text: ' paused until 3:40 PM, then window 2 of 3' }]
    case 'plugged':
      return [name, { text: ' paused until plugged in' }]
    case 'warning':
      return [
        name,
        { text: ' working, window 1 of 3. ' },
        { text: "Can't keep this Mac awake, so it may sleep while paused.", color: 'warning' },
      ]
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

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const t = await read($, now)
    const state = (await read($, pinned)) ?? STATES[Math.floor(t / STEP_MS) % STATES.length] ?? "working"
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box paddingX={2} width={e.props.bodyColumns}>
        <Text wrap="truncate-end">
          {words(state).map(p => (
            <Text color={p.color} bold={p.bold}>
              {p.text}
            </Text>
          ))}
        </Text>
      </Box>
    )
  })

  // The band sits between the stats box and the input: this row goes last.
  on('ui.render', { component: 'AbovePromptList' }, ($, e, next) => {
    const mine = e.props.rows.filter(r => r.plugin === PLUGIN)
    const others = e.props.rows.filter(r => r.plugin !== PLUGIN)
    return next({ ...e, props: { ...e.props, rows: [...others, ...mine] } })
  })
}
