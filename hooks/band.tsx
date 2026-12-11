import type { On } from 'claude-code'
import type { CantKeepAwake, Run } from '../types'
import { isInForce } from './battery'
import { cantKeepAwake } from './keep-awake'
import { getRun } from './run'
import { isWrappingUp } from './subagents'
import { capOf, nextWindow, windowText } from './windows'
import { clockTime } from './wording'

// The band (dotfiles#102, its form decided in docs/band.md): while a run is on, a label at the right of the prompt
// footer, after the engine's own mode labels ("focus", "memory paused"), says what Frogger is doing. It takes no rows
// and needs no other mod. Words only: "Frogger" green and bold, the rest dim.

// How the keep-awake warning names the machine.
const MACHINE = { macos: 'this Mac', linux: 'this computer', windows: 'this computer' } as const

// What the label says after "Frogger".
function words(run: Run, now: number, isAtSoftStop: boolean) {
  if (isInForce(run.pause, now)) {
    // A battery pause's `until` is when the run ends unplugged, not a wake.
    if (run.pause!.cause === 'battery') return ' paused until plugged in'
    if (run.pause!.cause === 'scheduled') return ` starts at ${clockTime(run.pause!.until, now)}`
    return ` paused until ${clockTime(run.pause!.until, now)}, then usage window ${nextWindow(run)} of ${capOf(run)}`
  }
  return ` ${isAtSoftStop ? 'wrapping up' : 'working'}, ${windowText(run)}`
}

// The one part in yellow: Frogger still guards the limits, but a sleeping machine wakes the session late.
const warningText = (cant: NonNullable<CantKeepAwake>) => `, can't keep ${cant.os === null ? 'this computer' : MACHINE[cant.os]} awake`

export function registerBand(on: On) {
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    // Reading the state while drawing redraws the label whenever the run changes.
    const run = await getRun($)
    const engine = await next(e)
    if (run === null) return engine
    const now = await $.clock.now()
    const isAtSoftStop = await isWrappingUp($)
    const cant = await cantKeepAwake($)
    const { Box, Text } = $.ui.resolve(e)
    // The engine's labels stay in the tree even when there are none, so what another mod draws there isn't hidden.
    return (
      <Box>
        {engine}
        {e.props.modes.length > 0 ? <Text dimColor> & </Text> : null}
        <Text color="success" bold>
          Frogger
        </Text>
        <Text dimColor>{words(run, now, isAtSoftStop)}</Text>
        {cant === null ? null : <Text color="warning">{warningText(cant)}</Text>}
      </Box>
    )
  })
}
