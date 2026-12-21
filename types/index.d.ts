export type BeelineEnabled = boolean

declare module 'claude-code' {
  interface PluginState {
    beeline: {
      enabled: Shaped<boolean>
      mode: Shaped<'flow' | '3colors'>
      threeColors: Shaped<string[]>
      threeChars: Shaped<number>
    }
  }
}
