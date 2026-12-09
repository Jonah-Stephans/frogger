// A usage window Frogger guards, as Claude Code's readings name it.
export type WindowKind = 'five_hour' | 'seven_day'

// A pause: the windows over their stops and when the session wakes, in `$.clock.now()` milliseconds.
export type Pause = { until: number; windows: WindowKind[] }

// A Frogger run, kept per session; `null` while Frogger is off. `isTestStopSpent`: the hand run's forced stop
// (FROGGER_TEST_FORCE_STOP) has happened in this run.
export type Run = { goal: string; pause: Pause | null; isTestStopSpent?: true }

// Frogger's keep-awake background task: the one running and when it started, or `null` when none runs.
export type KeepAwake = { taskId: string; startedAt: number } | null

declare module 'claude-code' {
  interface PluginState {
    frogger: {
      run: Run | null
      keepAwake: KeepAwake
    }
  }
}
