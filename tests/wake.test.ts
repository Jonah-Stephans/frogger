import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// What the engine stamps on a command Jonah types.
const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as const

// Stands for the engine beneath the mod: the session starts and takes commands.
function engine(on: On) {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.log', () => ({ value: undefined }))
}

test('the wake test starts a turn by itself once the delay has passed', async ($, on) => {
  engine(on)
  const clock = mock.clock(on, { now: 1_800_000_000_000 })
  const submitted: string[] = []
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    return { text: e.text }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = await $.command.run({ command: 'frogger-wake-test', args: '90', ...TYPED })
  expect(ran.text).toMatch(/in 90s by submit/)

  await clock.advance(89_000)
  expect(submitted).toEqual([])

  await clock.advance(1_000)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toMatch(/Frogger wake test.*fired after 90s, by submit/)
})

test('with send, the wake test messages its own session instead', async ($, on) => {
  engine(on)
  const clock = mock.clock(on)
  const sent: unknown[] = []
  on('session.id', () => ({ value: 'session-1' }))
  on('session.send', (_, e) => {
    sent.push(e.to)
    return { isDelivered: true }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'frogger-wake-test', args: 'send', ...TYPED })
  await clock.advance(60_000)

  expect(sent).toEqual(['session-1'])
})
