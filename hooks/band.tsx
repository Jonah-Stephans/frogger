import type { On } from 'claude-code'
import type { Run } from '../types'
import { windowText } from './windows'

// The band (dotfiles#102, its form decided in docs/band.md): while a run is on, a label at the right of the prompt
// footer, after the engine's own mode labels ("focus", "memory paused"), says what Frogger is doing. It takes no rows
// and needs no other mod. Words only: "Frogger" green and bold, the rest dim.

const RUN = { plugin: 'frogger', key: 'run' } as const

// What the label says after "Frogger".
function words(run: Run) {
  return ` working, ${windowText(run)}`
}

export function registerBand(on: On) {
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    // Reading the state while drawing redraws the label whenever the run changes.
    const { value: run = null } = await $.state.get(RUN)
    const engine = await next(e)
    if (run === null) return engine
    const { Box, Text } = $.ui.resolve(e)
    // The engine's labels stay in the tree even when there are none, so what another mod draws there isn't hidden.
    return (
      <Box>
        {engine}
        {e.props.modes.length > 0 ? <Text dimColor> & </Text> : null}
        <Text color="success" bold>
          Frogger
        </Text>
        <Text dimColor>{words(run)}</Text>
      </Box>
    )
  })
}
