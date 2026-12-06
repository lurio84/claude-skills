export type LogLine = string
export type Phase = 'idle' | 'running' | 'done'
export type Provider = 'agy' | 'deepseek'
/** A parallel delegation run in progress, shown as one dim row under the band, laid out like Claude's agent rows. */
export type SideRun = { provider: Provider; tag: string; secs: number; step: string | null; tokens: number; start: number; mode: 'requesting' | 'thinking' | 'responding' | 'tool'; verb: string }

declare module 'claude-code' {
  interface PluginState {
    'agy-live': { lines: Shaped<LogLine[]>; paneLines: Shaped<LogLine[]>; phase: Phase; provider: Provider; elapsed: number; frame: number; shownTokens: number; side: SideRun[] }
  }
}
