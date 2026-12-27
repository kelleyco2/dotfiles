export type FlowTheme = 'braille' | 'auto' | 'matrix' | 'red' | 'holiday' | 'snow'

declare module 'claude-code' {
  interface PluginState {
    flow: { isShowing: boolean; isOff: boolean; height: number; theme: FlowTheme }
  }
}
