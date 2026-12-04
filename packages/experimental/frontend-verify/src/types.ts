/**
 * Public types of frontend verification service.
 * @module @deepseek-ai/dsh-frontend-verify/types
 */

/** Request to start one frontend dev server process. */
export interface FrontendVerifyStartRequest {
  /** Project reference accepted by project-catalog resolve rules. */
  project: string
  /** Optional explicit serve command. Defaults to project `dev.serve`. */
  command?: string
  /** Optional explicit working directory. Defaults to project localPath. */
  workdir?: string
  /** URL readiness probe target. */
  url: string
}

/** Started server session facts. */
export interface FrontendVerifyServer {
  id: string
  projectId: string
  command: string
  workdir: string
  url: string
  startedAt: string
}

/** Request to probe one running server for readiness. */
export interface FrontendVerifyProbeRequest {
  /** Server id returned by start(). */
  id: string
  /** Optional probe timeout override in milliseconds. */
  timeoutMs?: number
  /** Optional probe interval override in milliseconds. */
  intervalMs?: number
  /**
   * Optional regex pattern to fail when recent server output indicates console
   * errors.
   */
  consoleErrorPattern?: string
  /**
   * Optional regex pattern to fail when recent server output indicates network
   * failures.
   */
  networkErrorPattern?: string
}

/** Result of one readiness probe run. */
export interface FrontendVerifyProbeResult {
  id: string
  url: string
  ready: boolean
  attempts: number
  elapsedMs: number
  statusCode?: number
  reason?: 'timeout' | 'process-exited' | 'request-failed' | 'console-assertion-failed' | 'network-assertion-failed'
  recentOutput: string
}

/** Request to verify readiness with bounded automatic repair rounds. */
export interface FrontendVerifyAutoRepairRequest {
  /** Server id returned by start(). */
  id: string
  /** Probe timeout override in milliseconds for each verification round. */
  timeoutMs?: number
  /** Probe interval override in milliseconds for each verification round. */
  intervalMs?: number
  /** Optional regex pattern to detect console error output. */
  consoleErrorPattern?: string
  /** Optional regex pattern to detect network error output. */
  networkErrorPattern?: string
  /** Ordered repair commands executed between probe rounds. */
  repairCommands: string[]
  /** Maximum repair rounds before giving up. */
  maxRepairRounds?: number
  /** Timeout override in milliseconds for each repair command run. */
  repairTimeoutMs?: number
}

/** One executed repair round and its outcome. */
export interface FrontendVerifyRepairRoundResult {
  round: number
  command: string
  exitCode: number | null
  signal: NodeJS.Signals | null
  reason?: 'repair-command-failed' | 'probe-not-ready'
}

/** Result of bounded verify-with-repair execution. */
export interface FrontendVerifyAutoRepairResult {
  id: string
  url: string
  ready: boolean
  roundsUsed: number
  maxRepairRounds: number
  finalReason?: 'repair-command-failed' | 'repair-budget-exhausted' | 'probe-ready'
  lastProbe: FrontendVerifyProbeResult
  rounds: FrontendVerifyRepairRoundResult[]
  recentOutput: string
}

/** Request to capture one frontend verification screenshot artifact. */
export interface FrontendVerifyCaptureScreenshotRequest {
  /** Server id returned by start(). */
  id: string
  /** Shell command that produces the screenshot file. */
  command: string
  /** Absolute path or workdir-relative path to the produced screenshot file. */
  outputPath: string
  /** Optional timeout override in milliseconds for screenshot command. */
  timeoutMs?: number
}

/** Result of one screenshot capture run. */
export interface FrontendVerifyCaptureScreenshotResult {
  id: string
  outputPath: string
  exitCode: number | null
  signal: NodeJS.Signals | null
  recentOutput: string
}

/** Result of stopping one server session. */
export interface FrontendVerifyStopResult {
  id: string
  stopped: boolean
  exitCode: number | null
  signal: NodeJS.Signals | null
  recentOutput: string
}

