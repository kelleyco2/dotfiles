export type MatrixRainMode = 'work' | 'blocked'
export type MatrixRainTheme = 'auto' | 'matrix' | 'red' | 'holiday' | 'snow'

declare module 'claude-code' {
  interface PluginState {
    'matrix-rain': { isRaining: boolean; isOff: boolean; height: number; theme: MatrixRainTheme }
  }
}
