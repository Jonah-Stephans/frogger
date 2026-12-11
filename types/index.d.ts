// A usage window Frogger guards, as Claude Code's readings name it.
export type WindowKind = 'five_hour' | 'seven_day'

// A pause: the windows over their stops and when the session wakes, in `$.clock.now()` milliseconds. `cause`
// 'unchecked': Frogger couldn't check the usage (unreadable, or a guard threw), so no window is named and it
// looks again soon; 'battery': the machine is on battery below 10% (hooks/battery.ts), so no window is named and
// `until` is when the run ends if it is still unplugged; 'scheduled': the run hasn't started yet (hooks/start.ts),
// so no window is named and `until` is its start time.
// `isSameWindow`: the pause came on the first reply after a wake (another session had used the new window), so
// the run is still in the usage window it was in.
export type Pause = { until: number; windows: WindowKind[]; cause?: 'unchecked' | 'battery' | 'scheduled'; isSameWindow?: true }

// A Frogger run, kept per session; `null` while Frogger is off. `isTestStopSpent`: the hand run's forced stop
// (FROGGER_TEST_FORCE_STOP) has happened in this run. `sinceWake`: requests let through since the last wake, kept
// until the first reply's numbers are in (hooks/same-window.ts). `start`: set while the run's work hasn't started
// (hooks/start.ts). `window`, `cap` and `isCapTold` belong to hooks/windows.ts.
export type Run = { goal: string; pause: Pause | null; isTestStopSpent?: true; sinceWake?: number; start?: PendingStart } & RunWindows

// A run whose work hasn't started yet: it waits for its start time, or for the turn that set it up to end. `command`:
// the slash command the user paired with the goal, which Frogger runs when the work starts.
export type PendingStart = { command?: PairedCommand }

// A slash command as Frogger runs it: its name as the session lists it (a plugin's skill as `<plugin>:<name>`), and
// everything typed after the name.
export type PairedCommand = { name: string; args: string }

// The usage window the run is in (from 1), the most it may use (3 unless the user chose), and whether the agent
// has been told that the last one is at its soft stop. Absent on a run an older Frogger started: read through
// hooks/windows.ts, which fills in the defaults.
export type RunWindows = { window?: number; cap?: number; isCapTold?: true }

// A sub-agent the hard stop cut off, with what it was doing, for the wake message.
export type CutOff = { id: string; description: string; type: string }

// What the stops know of sub-agents during a run (hooks/subagents.ts): whether the main agent has had the
// soft-stop message in this usage window, and the sub-agents the hard stop cut off. `isAtSoftStop`: the last tool
// call found a usage window at its soft stop, so the run is wrapping up (the band says so).
export type Subagents = { isSoftStopTold: boolean; cutOff: CutOff[]; isAtSoftStop?: boolean }

// Frogger's keep-awake background task: the one running and when it started, or `null` when none runs.
export type KeepAwake = { taskId: string; startedAt: number } | null

// Set while a run is on and Frogger can't keep the machine awake, with the system it runs on (null when that couldn't
// be told), so the band can warn for as long as it applies; `null` otherwise.
export type CantKeepAwake = { os: 'macos' | 'linux' | 'windows' | null } | null

declare module 'claude-code' {
  interface PluginState {
    frogger: {
      run: Run | null
      subagents: Subagents | null
      keepAwake: KeepAwake
      cantKeepAwake: CantKeepAwake
    }
  }
}
