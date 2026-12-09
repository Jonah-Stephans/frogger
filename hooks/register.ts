import type { Register } from 'claude-code'

// Frogger 1 (#104): a debug trigger that proves the mod can wake its own idle session,
// the step the whole design rests on. `/frogger-wake-test [seconds] [send]` waits,
// then starts a new turn with `$.prompt.submit`, or with `send` messages the session's
// own id instead (the second choice). Removed once ticket 3 builds the real wake.

const DEFAULT_SECONDS = 60

const WAKE_TEXT = 'Frogger wake test: this turn was started by the Frogger mod, not typed. Reply with one word: woke.'

type Way = 'submit' | 'send'

function parseArgs(args: string): { seconds: number; way: Way } {
  const words = args.trim().split(/\s+/).filter(Boolean)
  const n = words.map(Number).find(x => Number.isFinite(x) && x > 0)
  return { seconds: n ?? DEFAULT_SECONDS, way: words.includes('send') ? 'send' : 'submit' }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.command.register({
      name: 'frogger-wake-test',
      description: 'Frogger debug: wake this idle session after a delay',
      argumentHint: '[seconds] [send]',
    })
    return result
  })

  on('command.run', { command: 'frogger-wake-test' }, async ($, e) => {
    const { seconds, way } = parseArgs(e.args)
    const armedAt = await $.clock.now()
    $.clock.after(seconds * 1000, async () => {
      const late = Math.round(((await $.clock.now()) - armedAt) / 1000)
      const text = `${WAKE_TEXT} (armed ${seconds}s ago, fired after ${late}s, by ${way})`
      if (way === 'send') {
        const sessionId = await $.session.id()
        const sent = await $.session.send({ to: { sessionId }, text })
        $.ui.log(`frogger wake test: send ${sent.isDelivered ? 'delivered' : `refused: ${sent.reason}`}`)
      } else {
        const submitted = await $.prompt.submit({ text })
        $.ui.log(`frogger wake test: submit ${'drop' in submitted && submitted.drop ? 'dropped' : 'entered'}`)
      }
    })
    return { text: `Frogger will wake this session in ${seconds}s by ${way}. Leave it idle.` }
  })
}
