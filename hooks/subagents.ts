import type { EngineInterface, ToolCallInput } from 'claude-code'
import type { Subagents, WindowKind } from '../types'
import { readStop, UNREADABLE } from './stops'
import { windowsAre } from './wording'

// The soft stop (dotfiles#97): near a limit Frogger stops new work at a clean point between sub-agents. New
// sub-agents are refused, the ones running keep going, and a main agent with none running is told once.

const SUBAGENTS = { plugin: 'frogger', key: 'subagents' } as const

const EMPTY: Subagents = { isSoftStopTold: false, cutOff: [], isAtSoftStop: false }

// A sub-agent in one of these is still working; the rest have ended (or, for a teammate, wait for a message).
const WORKING = new Set(['pending', 'running', 'waiting'])

async function getSubagents($: EngineInterface): Promise<Subagents> {
  const { value } = await $.state.get(SUBAGENTS)
  return value ?? EMPTY
}

async function setSubagents($: EngineInterface, change: Partial<Subagents>) {
  await $.state.set(SUBAGENTS, { ...(await getSubagents($)), ...change })
}

// Forgets the soft stop and the cut-off sub-agents: at the start and end of a run.
export async function resetSubagents($: EngineInterface) {
  await $.state.set(SUBAGENTS, null)
}

async function working($: EngineInterface) {
  return (await $.agent.list()).filter(a => WORKING.has(a.status))
}

// Notes whether a usage window is at its soft stop, as the last tool call found it: the band says "wrapping up"
// while it is. Forgotten with the usage window (`wakeCutOffs`) and at the run's start and end.
export async function noteSoftStop($: EngineInterface, isAt: boolean) {
  const subagents = await getSubagents($)
  if ((subagents.isAtSoftStop === true) !== isAt) await setSubagents($, { isAtSoftStop: isAt })
}

// Whether the run is wrapping up: the last tool call found a usage window at its soft stop. The band reads it while
// drawing, so it redraws when this changes.
export async function isWrappingUp($: EngineInterface) {
  return (await getSubagents($)).isAtSoftStop === true
}

// Whether any sub-agent is still working.
export async function isAnyWorking($: EngineInterface) {
  return (await working($)).length > 0
}

// The soft-stop message; with no `kinds`, for usage Frogger couldn't read.
function softStopText(kinds?: WindowKind[]) {
  const why =
    kinds === undefined ? "Frogger can't read your usage right now" : `Frogger: ${windowsAre(kinds)} nearly used up`
  return (
    `${why}, so stop at a clean point. Start no new work and launch no new ` +
    'sub-agents. Let the sub-agents already running finish, then end your turn. Frogger pauses the session and ' +
    'wakes it when the usage window reopens, and the work carries on from there.'
  )
}

// What the soft stop does to a tool call: refuses it (`deny`), lets it run and tells the agent beside its result
// (`tell`), or, undefined, lets it run untouched.
export type SoftStopAnswer = { deny: string } | { tell: string } | undefined

// What the soft stop does to a tool call. Asked by the tool-call guard while a run is on and not paused. An Agent
// launch is refused every time; the main agent's other calls run, and the first of them in a usage window carries the
// message, only when no sub-agent is running (an orchestrator hears it when it next launches one), so the agent
// finishes its current step. Sub-agents' calls and Frogger's own tools always run.
export async function softStop($: EngineInterface, e: ToolCallInput): Promise<SoftStopAnswer> {
  const reading = await readStop($, 'soft').catch(() => UNREADABLE)
  // Unread usage counts as over for a launch, the one call the soft stop must hold; the hard stop guards the rest.
  if (!reading.isReadable) return e.tool === 'Agent' ? { deny: softStopText() } : undefined
  const over = reading.over.map(w => w.kind)
  await noteSoftStop($, over.length > 0)
  const { isSoftStopTold } = await getSubagents($)
  if (over.length === 0) {
    if (isSoftStopTold) await setSubagents($, { isSoftStopTold: false })
    return undefined
  }
  const isMain = e.agentId === undefined
  if (e.tool === 'Agent') {
    if (isMain) await setSubagents($, { isSoftStopTold: true })
    return { deny: softStopText(over) }
  }
  if (!isMain || isSoftStopTold || e.tool.startsWith('mcp__frogger__')) return undefined
  if (await isAnyWorking($)) return undefined
  await setSubagents($, { isSoftStopTold: true })
  return { tell: softStopText(over) }
}

// At the hard stop, once a request is refused: notes the sub-agents the stop cuts off (every one still working,
// and `refused`, the sub-agent whose request was refused) and stops the working ones with the TaskStop tool,
// which takes an unnamed background sub-agent by its id. A stop that fails is logged and the rest go on: the
// sub-agent's next request is refused anyway.
export async function cutOff($: EngineInterface, refused?: string) {
  const agents = await $.agent.list()
  const stopping = agents.filter(a => WORKING.has(a.status))
  const cut = agents.filter(a => WORKING.has(a.status) || a.id === refused)
  const { cutOff: known } = await getSubagents($)
  const added = cut.filter(a => !known.some(k => k.id === a.id))
  if (added.length > 0) {
    await setSubagents($, { cutOff: [...known, ...added.map(a => ({ id: a.id, description: a.description, type: a.type }))] })
  }
  for (const a of stopping) {
    await $.tool.call({ tool: 'TaskStop', task_id: a.id }).catch(error => {
      $.ui.log(`frogger: TaskStop ${a.id} failed: ${String(error)}`)
    })
  }
}

// For the wake message: the sub-agents the hard stop cut off, with what each was doing, so the orchestrator can
// send that work out again; empty when none was. The list is spent, and the soft stop is forgotten with the old
// usage window.
export async function wakeCutOffs($: EngineInterface): Promise<string> {
  const { cutOff: cut } = await getSubagents($)
  await setSubagents($, EMPTY)
  if (cut.length === 0) return ''
  const lines = cut.map(a => `- ${a.description} (${a.type}, id ${a.id})`)
  const [these, they, their] = cut.length > 1 ? ['these sub-agents', 'they', 'their'] : ['this sub-agent', 'it', 'its']
  return `\n\nThe stop cut off ${these} before ${they} finished, so ${their} work is not done:\n${lines.join('\n')}\nSend that work out again.`
}
