import type { Engine, MockClock } from 'claude-code/testing'
import type { AgentInfo, On, SessionRateLimit } from 'claude-code'
import { mock } from 'claude-code/testing'

// The world beneath the mod, shared by every test file: the engine, the model, the account and the machine.

export const NOW = 1_800_000_000_000
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

// The plugin's skill is its slash command: `/frogger` runs it under this name.
export const SKILL = 'frogger:frogger'
export const START = 'mcp__frogger__frogger_start'

// What the engine stamps on a command Jonah types.
export const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as const

export const iso = (ms: number) => new Date(ms).toISOString()

export type Os = 'macos' | 'linux' | 'windows'

const MAC_MARKER = '/System/Library/CoreServices/SystemVersion.plist'

// What `pmset -g batt` prints (the plugged-in one as this Mac printed it, 2026-12-09).
export const MAC = {
  low: "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=7340131)\t8%; discharging; 0:21 remaining present: true\n",
  half: "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=7340131)\t52%; discharging; 3:10 remaining present: true\n",
  lowCharging: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=7340131)\t8%; charging; 2:05 remaining present: true\n",
  pluggedIn: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=7340131)\t71%; charging; 0:59 remaining present: true\n",
}

export type WorldOptions = {
  // The clock's start (default NOW).
  now?: number
  // The machine (default macOS).
  os?: Os
  // The process environment (the hand-run switches).
  env?: Record<string, string>
  // What an earlier load of the mod left in the session's state, read until the mod writes that key again: a reload
  // of the module, which the harness can't do. Only the reload tests use it.
  earlierState?: Record<string, unknown>
}

export type World = ReturnType<typeof world>

// Stands for the engine, the model, the account and the machine beneath the mod.
//
// In: `readings` is the account's usage as this session's last API response reported it (a subscription well under
// its stops to begin with: Frogger refuses to start on an account with none); `agents` the session's sub-agents as
// `$.agent.list` shows them; `battery` what the battery command prints (or `{ fails }`); `sessionId` the session
// the process runs. The failures a test switches on: `usageBroken` (Claude Code can't read the usage), `envBroken`
// and `clockBroken` (a `$` call the guards make fails), `refuseBash` (the engine refuses a background Bash call with
// that reason), `refuseTools` (tool registrations refused). `forgetState()` stands for a new process: the session's
// state reads empty until the mod writes it again, and the store keeps what it held.
//
// Out: `requests` the model requests that reached the model (by turn id) and `requesters` whose they were ('main'
// or a sub-agent's id); `aborted` the turns the mod cancelled; `submitted` the prompts that got past the mod; `ran`
// the tool calls that reached their tools (`<agentId>:<tool>` for a sub-agent's); `started` the background Bash
// tasks (keep-awake) with their ids; `stopped` the task ids TaskStop reached; `batteryReads` the battery commands;
// `commands` the commands that reached the engine (`available` the ones the session has); `tools` the tools
// registered; `logs` the transcript lines.
export function world(on: On, options: WorldOptions = {}) {
  const env = options.env ?? {}
  const os = options.os ?? 'macos'
  const now = options.now ?? NOW
  const store = new Map<string, unknown>()
  const earlier = new Map(Object.entries(options.earlierState ?? {}))
  const w = {
    readings: [
      { kind: 'five_hour', percentUsed: 10, resetsAt: iso(now + 4 * HOUR) },
      { kind: 'seven_day', percentUsed: 10, resetsAt: iso(now + 100 * HOUR) },
    ] as SessionRateLimit[],
    agents: [] as AgentInfo[],
    battery: MAC.pluggedIn as string | { fails: string },
    sessionId: 's1',
    usageBroken: false,
    envBroken: false,
    clockBroken: false,
    refuseBash: undefined as string | undefined,
    refuseTools: [] as string[],
    requests: [] as string[],
    requesters: [] as string[],
    aborted: [] as string[],
    submitted: [] as string[],
    ran: [] as string[],
    started: [] as { command: string; taskId: string }[],
    stopped: [] as string[],
    batteryReads: [] as string[][],
    commands: [] as { command: string; args: string }[],
    // The slash commands the session has, as `$.command.list` names them (a plugin's skills under `<plugin>:<name>`).
    available: ['frogger:frogger', 'no-comments', 'pretend-this-matters', 'pagekeeper:pk-implements'],
    tools: [] as string[],
    logs: [] as string[],
    isStateForgotten: false,
    forgetState() {
      w.isStateForgotten = true
    },
    clock: undefined as unknown as MockClock,
    // The keys of what Frogger keeps on disk across sessions ($.store), for checks that it cleans up after itself.
    stored: () => [...store.keys()],
  }

  // mock.clock answers `$.clock`; its `clock.now` answer is wrapped so a test can make it fail.
  const onWithBreakableClock = ((event: string, ...rest: unknown[]) => {
    if (event !== 'clock.now') return (on as (...a: unknown[]) => unknown)(event, ...rest)
    const hook = rest[rest.length - 1] as (...a: unknown[]) => unknown
    const wrapped = (...a: unknown[]) => (w.clockBroken ? { deny: 'the clock is broken' } : hook(...a))
    return (on as (...a: unknown[]) => unknown)(event, ...rest.slice(0, -1), wrapped)
  }) as On
  w.clock = mock.clock(onWithBreakableClock, { now })

  const withOs = os === 'windows' ? { OS: 'Windows_NT', ...env } : env
  on('env.get', (_, e) => (w.envBroken ? { deny: 'the environment is broken' } : { value: withOs[e.name] }))
  on('fs.exists', (_, e) => ({ value: os === 'macos' && e.path === MAC_MARKER }))

  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.delete', (_, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('state.get', (_, e, next) => {
    if (w.isStateForgotten) return { value: { value: undefined, version: 0 } }
    if (earlier.has(e.key)) return { value: { value: earlier.get(e.key), version: 1 } }
    return next(e)
  })
  on('state.set', (_, e, next) => {
    w.isStateForgotten = false
    earlier.delete(e.key)
    return next(e)
  })

  on('session.id', () => ({ value: w.sessionId }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.usage', () =>
    w.usageBroken
      ? { deny: 'usage is unreadable' }
      : { value: { startedAt: now, context: { window: 200_000 }, rateLimits: w.readings } },
  )

  on('process.run', (_, e) => {
    w.batteryReads.push([...e.argv])
    if (typeof w.battery !== 'string') return { deny: w.battery.fails }
    return { value: { exitCode: 0, stdout: w.battery, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  on('agent.list', () => ({ value: w.agents }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('command.list', () => ({
    value: w.available.map(name => ({ name, description: name, source: name.includes(':') ? 'plugin' : 'user' })),
  }))
  on('command.run', (_, e) => {
    w.commands.push({ command: e.command, args: e.args })
    return { text: '' }
  })
  on('tool.register', (_, e) => {
    if (w.refuseTools.includes(e.name)) throw new Error(`refused ${e.name}`)
    w.tools.push(e.name)
    return { value: { tool: `mcp__frogger__${e.name}` } }
  })
  on('ui.log', (_, e) => {
    w.logs.push(e.text)
    return { value: undefined }
  })

  on('turn.abort', (_, e) => {
    w.aborted.push(e.turnId)
    return { value: undefined }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => {
    w.submitted.push(e.text)
    return { text: e.text }
  })
  on('turn.step', async function* (_, e) {
    w.requests.push(e.turnId)
    w.requesters.push(e.agentId ?? 'main')
    yield { kind: 'text', index: 0, text: 'working' }
    return { turnId: e.turnId, index: e.index, answer: 'working', toolUses: [], stopReason: 'end_turn', usage: null }
  })

  // No settings rule allows a background Bash command (the keep-awake task): the session's own verdict is an ask.
  // Everything else is allowed.
  on('tool.check', (_, e) => {
    const isBackground = e.tool === 'Bash' && (e.input as { run_in_background?: unknown } | undefined)?.run_in_background === true
    return { decision: isBackground ? ('ask' as const) : ('allow' as const) }
  })
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash' && e.run_in_background === true) {
      if (w.refuseBash !== undefined) return { deny: w.refuseBash }
      const taskId = `b${w.started.length + 1}`
      w.started.push({ command: e.command, taskId })
      return { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: taskId } }
    }
    if (e.tool === 'TaskStop') {
      const id = String(e.task_id)
      w.stopped.push(id)
      w.agents = w.agents.map(a => (a.id === id ? { ...a, status: 'killed' } : a))
      return { result: { message: `Successfully stopped task: ${id}`, task_id: id, task_type: 'local_bash' } }
    }
    w.ran.push(e.agentId === undefined ? e.tool : `${e.agentId}:${e.tool}`)
    return { result: 'ran' }
  })
  return w
}

// One model request of a turn, the main agent's or (with `agentId`) a sub-agent's, as the engine sends it; resolves
// to the response the chain settled on.
export async function request($: Engine, turnId: string, agentId?: string) {
  const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1, ...(agentId ? { agentId } : {}) })
  for (;;) {
    const item = await stream.next()
    if (item.done) return item.value
  }
}

export async function startSession($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

// What the model reads beside a tool call's result that the user never sees (Frogger's soft-stop message), or
// undefined when nothing rides along.
export const toldWith = (result: { context?: readonly string[] }) => result.context?.join('\n')
