// A usage window Frogger guards, as Claude Code's readings name it.
export type WindowKind = 'five_hour' | 'seven_day'

// A pause: the windows over their stops and when the session wakes, in `$.clock.now()` milliseconds.
export type Pause = { until: number; windows: WindowKind[] }

// A Frogger run, kept per session; `null` while Frogger is off. `isTestStopSpent`: the hand run's forced stop
// (FROGGER_TEST_FORCE_STOP) has happened in this run.
export type Run = { goal: string; pause: Pause | null; isTestStopSpent?: true }

declare module 'claude-code' {
  interface PluginState {
    frogger: {
      run: Run | null
    }
  }
}
