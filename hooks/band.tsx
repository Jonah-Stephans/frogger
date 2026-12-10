import type { On } from 'claude-code'
import type { CantKeepAwake, Run } from '../types'
import { isInForce } from './battery'
import { capOf, nextWindow, windowText } from './windows'

// The band (dotfiles#102, its form decided in docs/band.md): while a run is on, a label at the right of the prompt
// footer, after the engine's own mode labels ("focus", "memory paused"), says what Frogger is doing. It takes no rows
// and needs no other mod. Words only: "Frogger" green and bold, the rest dim.

const RUN = { plugin: 'frogger', key: 'run' } as const
const SUBAGENTS = { plugin: 'frogger', key: 'subagents' } as const
const CANT_KEEP_AWAKE = { plugin: 'frogger', key: 'cantKeepAwake' } as const

// How the keep-awake warning names the machine.
const MACHINE = { macos: 'this Mac', linux: 'this computer', windows: 'this computer' } as const

// What the label says after "Frogger".
function words(run: Run, now: number, isAtSoftStop: boolean) {
  if (isInForce(run.pause, now)) {
    // A battery pause's `until` is when the run ends unplugged, not a wake.
    if (run.pause!.cause === 'battery') return ' paused until plugged in'
    return ` paused until ${clockTime(run.pause!.until, now)}, then usage window ${nextWindow(run)} of ${capOf(run)}`
  }
  return ` ${isAtSoftStop ? 'wrapping up' : 'working'}, ${windowText(run)}`
}

// The one part in yellow: Frogger still guards the limits, but a sleeping machine wakes the session late.
const warningText = (cant: NonNullable<CantKeepAwake>) => `, can't keep ${cant.os === null ? 'this computer' : MACHINE[cant.os]} awake`

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// A clock time in the user's local time and format, as the mod's runtime has them (its time zone and LANG's locale:
// "3:40 PM" in en-US, "15:40" in en-GB), with the weekday when it isn't today ("Fri 3:40 PM"), as a weekly wait can
// be days long. Without Intl, a 12-hour time.
function clockTime(at: number, now: number) {
  const date = new Date(at)
  const isToday = date.toDateString() === new Date(now).toDateString()
  try {
    const text = date.toLocaleString(undefined, { ...(isToday ? {} : { weekday: 'short' }), hour: 'numeric', minute: '2-digit' })
    // Some locales put a narrow or no-break space before AM/PM; the terminal draws a plain one more reliably.
    return text.replace(/[\u202f\u00a0]/g, ' ')
  } catch {
    const h = date.getHours()
    const time = `${h % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
    return isToday ? time : `${WEEKDAYS[date.getDay()]} ${time}`
  }
}

export function registerBand(on: On) {
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    // Reading the state while drawing redraws the label whenever the run changes.
    const { value: run = null } = await $.state.get(RUN)
    const engine = await next(e)
    if (run === null) return engine
    const now = await $.clock.now()
    const { value: subagents = null } = await $.state.get(SUBAGENTS)
    const { value: cant = null } = await $.state.get(CANT_KEEP_AWAKE)
    const { Box, Text } = $.ui.resolve(e)
    // The engine's labels stay in the tree even when there are none, so what another mod draws there isn't hidden.
    return (
      <Box>
        {engine}
        {e.props.modes.length > 0 ? <Text dimColor> & </Text> : null}
        <Text color="success" bold>
          Frogger
        </Text>
        <Text dimColor>{words(run, now, subagents?.isAtSoftStop === true)}</Text>
        {cant === null ? null : <Text color="warning">{warningText(cant)}</Text>}
      </Box>
    )
  })
}
