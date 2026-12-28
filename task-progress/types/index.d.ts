export type Task = {
  id: string
  label: string
  path: string | null
  /** The output file was seen at `path`; until then the poll searches the session folders for it. */
  found?: boolean
  startedAt: number
  endedAt: number | null
  exitCode: number | null
  cur: number | null
  total: number | null
  frac: number | null
  /** When `frac` last changed: the band extrapolates from here so the bar moves between log updates. */
  changedAt: number
  note: string
  tail: string[]
  /** Files the command itself sends its output to (`> build.log`): the one written last is the log to follow. */
  logs?: string[]
  /** The command, whitespace collapsed: the key its past durations are kept under in `$.store`. */
  key?: string
  /** Its average past duration (ms) when it last ran to exit 0; the bar fills by time against it when the log gives no number. */
  expectMs?: number | null
}

/** Past run times per command, kept across sessions in `$.store` under `durations`. */
export type Durations = Record<string, { ms: number; n: number; at: number }>

declare module 'claude-code' {
  interface PluginState {
    'task-progress': { tasks: Task[]; viewing: string | null; visible: boolean }
  }
}
