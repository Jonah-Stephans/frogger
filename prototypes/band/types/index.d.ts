export type BandState = 'working' | 'wrapping' | 'paused' | 'plugged' | 'warning'

declare module 'claude-code' {
  interface PluginState {
    'frogger-band-prototype': { now: number; pinned: BandState | null }
  }
}
