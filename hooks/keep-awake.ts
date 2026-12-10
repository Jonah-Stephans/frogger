import type { EngineInterface, On } from 'claude-code'
import type { CantKeepAwake, KeepAwake } from '../types'

// Keep-awake (dotfiles#100): while a run is on, the machine must not sleep, or the wake at the reset comes late.
// The keep-awake command runs as a background task of the Bash tool, not as a process of the mod's own: the
// Desktop app leaves a session with a running background task alone, where it would pause an idle one, end it
// under memory pressure, or restart under it for an update.

const KEEP_AWAKE = { plugin: 'frogger', key: 'keepAwake' } as const
const CANT_KEEP_AWAKE = { plugin: 'frogger', key: 'cantKeepAwake' } as const

export type Os = 'macos' | 'linux' | 'windows'

// Each command keeps the system from sleeping on idle and lets the display sleep. Each also ends with Claude
// Code ($PPID: the Bash tool's shell is Claude Code's child), so a crash can't leave the machine awake for good.
const COMMAND: Record<Os, string> = {
  macos: 'exec caffeinate -i -w $PPID',
  linux:
    'exec systemd-inhibit --what=idle:sleep --who=Frogger --why="Frogger is running a session" --mode=block ' +
    'tail --pid=$PPID -f /dev/null',
  // SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) holds while PowerShell runs, which is as long as
  // its parent shell does. No double quotes inside, so Git Bash passes the script to powershell.exe unchanged.
  windows:
    'powershell.exe -NoProfile -NonInteractive -Command "' +
    "\\$k = Add-Type -Name Power -Namespace Frogger -PassThru -MemberDefinition ('[DllImport(' + [char]34 + " +
    "'kernel32.dll' + [char]34 + ')] public static extern uint SetThreadExecutionState(uint f);'); " +
    '[void]\\$k::SetThreadExecutionState([uint32]2147483649); ' +
    "\\$p = (Get-CimInstance Win32_Process -Filter ('ProcessId=' + \\$PID)).ParentProcessId; " +
    'while (Get-Process -Id \\$p -ErrorAction SilentlyContinue) { Start-Sleep 60 }"',
}

const DESCRIPTION = 'Keep this machine awake while Frogger runs'

// Which system the session runs on. Windows names itself in the environment; macOS by a file only it has.
export async function os($: EngineInterface): Promise<Os> {
  if ((await $.env.get('OS')) === 'Windows_NT') return 'windows'
  return (await $.fs.exists('/System/Library/CoreServices/SystemVersion.plist')) ? 'macos' : 'linux'
}

const isKeepAwake = (command: unknown) => Object.values(COMMAND).includes(command as string)

// A task that ends sooner than this after its start couldn't run (a missing command, a sandbox): starting it
// again would only fail again. Claude Code reaps a task only after 30 idle minutes.
const MIN_LIFE_MS = 5 * 60_000

const warning = (reason: string) =>
  `Frogger can't keep this machine awake (${reason.trim()}). It still guards your usage limits, but if the ` +
  `machine sleeps, the wake when a usage window reopens comes late.`

// Starts the keep-awake task for a run. Resolves to the warning the user gets when it can't run (also logged in
// the transcript), or undefined once it runs. Never throws: a run goes on without it.
export async function startKeepAwake($: EngineInterface): Promise<string | undefined> {
  const reason = await startTask($)
  await noteCantKeepAwake($, reason !== undefined)
  if (reason === undefined) return undefined
  $.ui.log(warning(reason))
  return warning(reason)
}

// Whether Frogger can't keep the machine awake during this run, with the system it runs on; null when it can (or no
// run is on). The band reads it while drawing, so it redraws when this changes.
export async function cantKeepAwake($: EngineInterface): Promise<CantKeepAwake> {
  const { value = null } = await $.state.get(CANT_KEEP_AWAKE)
  return value
}

// Notes whether the machine can't be kept awake, for the band's warning; writes only a change, so a session with
// Frogger off writes nothing. Never throws.
async function noteCantKeepAwake($: EngineInterface, isCant: boolean) {
  try {
    const { value = null } = await $.state.get(CANT_KEEP_AWAKE)
    if ((value !== null) === isCant) return
    await $.state.set(CANT_KEEP_AWAKE, isCant ? { os: await os($).catch(() => null) } : null)
  } catch (error) {
    $.ui.log(`frogger: ${String(error)}`)
  }
}

// Starts the keep-awake task through the Bash tool, in the background. Resolves to why it couldn't, or
// undefined once it runs.
async function startTask($: EngineInterface): Promise<string | undefined> {
  try {
    // For a hand run: `FROGGER_TEST_NO_KEEP_AWAKE=1` stands for a keep-awake command that was refused.
    if ((await $.env.get('FROGGER_TEST_NO_KEEP_AWAKE')) === '1') return 'FROGGER_TEST_NO_KEEP_AWAKE is set'
    const command = COMMAND[await os($)]
    const call = await $.tool.call({ tool: 'Bash', command, description: DESCRIPTION, run_in_background: true })
    if (call.deny !== undefined) return call.deny
    const taskId = call.isError === true ? undefined : call.result.backgroundTaskId
    if (taskId === undefined) return call.text ?? 'the Bash tool started no background task'
    await $.state.set(KEEP_AWAKE, { taskId, startedAt: await $.clock.now() })
    return undefined
  } catch (error) {
    return String(error)
  }
}

// At a session's start: a reload, or Claude Code starting again on a resumed session, mid-run. Whether the old
// task survived isn't known, so a fresh one starts and then the old one is stopped, with no gap between. With no
// run on, a task left over is stopped.
export async function restartKeepAwake($: EngineInterface, isRunOn: boolean) {
  const { value = null } = await $.state.get(KEEP_AWAKE)
  if (!isRunOn) return stopKeepAwake($)
  if ((await startKeepAwake($)) === undefined && value !== null) await stopTask($, value.taskId)
}

// Stops the keep-awake task, if one runs.
export async function stopKeepAwake($: EngineInterface) {
  await noteCantKeepAwake($, false)
  const { value = null } = await $.state.get(KEEP_AWAKE)
  if (value === null) return
  await $.state.set(KEEP_AWAKE, null)
  await stopTask($, value.taskId)
}

// Never throws: a task already gone is as good as stopped.
async function stopTask($: EngineInterface, taskId: string) {
  try {
    await $.tool.call({ tool: 'TaskStop', task_id: taskId })
  } catch {
    // Gone already, or nothing to stop it with: Claude Code ends its tasks when it exits.
  }
}

export function registerKeepAwake(on: On) {
  // Claude Code may stop the task (it reaps background tasks under critical memory pressure after 30 idle
  // minutes), and its end comes as a notification that would wake the session. Frogger starts the task again
  // and keeps the notification from the model: it's Frogger's business, and mid-pause it would start a turn.
  on('prompt.submit', { origin: { kind: 'task-notification' } }, async ($, e, next) => {
    const { value = null } = await $.state.get(KEEP_AWAKE)
    if (value === null || !e.text.includes(`<task-id>${value.taskId}</task-id>`)) return next(e)
    if ((await $.clock.now()) - value.startedAt < MIN_LIFE_MS) {
      await $.state.set(KEEP_AWAKE, null)
      await noteCantKeepAwake($, true)
      $.ui.log(warning('its keep-awake command ended as soon as it started'))
      return { drop: "Frogger's keep-awake task ended." }
    }
    await startKeepAwake($)
    return { drop: 'Frogger started its keep-awake task again.' }
  })

  // The session's rules have no entry for Frogger's own command, and a plugin's call can't ask anyone: Frogger
  // answers for its own keep-awake call where the session would ask. A deny (a policy, a rule) stands.
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision !== 'ask' || next.origin.plugin !== $.plugin.name) return verdict
    const { command } = (e.input ?? {}) as { command?: unknown }
    return isKeepAwake(command) ? { decision: 'allow', reason: 'Frogger keeps the machine awake during a run' } : verdict
  })
}
