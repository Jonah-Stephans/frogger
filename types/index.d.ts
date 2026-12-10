// A usage window Frogger guards, as Claude Code's readings name it.
export type WindowKind = 'five_hour' | 'seven_day'

// A pause: the windows over their stops and when the session wakes, in `$.clock.now()` milliseconds.
export type Pause = { until: number; windows: WindowKind[] }

// A Frogger run, kept per session; `null` while Frogger is off. `isTestStopSpent`: the hand run's forced stop
// (FROGGER_TEST_FORCE_STOP) has happened in this run. `window`, `cap` and `isCapTold` belong to hooks/windows.ts.
export type Run = { goal: string; pause: Pause | null; isTestStopSpent?: true } & RunWindows

// The usage window the run is in (from 1), the most it may use (3 unless the user chose), and whether the agent
// has been told that the last one is at its soft stop. Absent on a run an older Frogger started: read through
// hooks/windows.ts, which fills in the defaults.
export type RunWindows = { window?: number; cap?: number; isCapTold?: true }

// A sub-agent the hard stop cut off, with what it was doing, for the wake message.
export type CutOff = { id: string; description: string; type: string }

// What the stops know of sub-agents during a run (hooks/subagents.ts): whether the main agent has had the
// soft-stop message in this usage window, and the sub-agents the hard stop cut off.
export type Subagents = { isSoftStopTold: boolean; cutOff: CutOff[] }

declare module 'claude-code' {
  interface PluginState {
    frogger: {
      run: Run | null
      subagents: Subagents | null
    }
  }
}
