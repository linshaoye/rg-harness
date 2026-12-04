/**
 * Public types of the development orchestrator service.
 * @module @deepseek-ai/dsh-dev-orchestrator/types
 */

import type { ProjectId } from '@deepseek-ai/dsh-project-catalog'

/** Frontend verification request attached to one orchestrator run. */
export interface DevOrchestratorFrontendVerifyRequest {
  /** Target project reference (id/label/path) to run frontend verification on. */
  project: string
  /** Frontend readiness URL. */
  url: string
  /** Probe timeout override in milliseconds. */
  timeoutMs?: number
  /** Probe interval override in milliseconds. */
  intervalMs?: number
  /** Optional regex pattern to detect console error output. */
  consoleErrorPattern?: string
  /** Optional regex pattern to detect network error output. */
  networkErrorPattern?: string
  /** Optional bounded repair commands executed before re-probing. */
  repairCommands?: string[]
  /** Maximum repair rounds when repair commands are provided. */
  maxRepairRounds?: number
  /** Timeout override in milliseconds for each repair command run. */
  repairTimeoutMs?: number
  /** Optional screenshot capture command after verification succeeds. */
  screenshot?: {
    command: string
    outputPath: string
    timeoutMs?: number
  }
}

/** Frontend verification outcome captured in one project result. */
export interface DevOrchestratorFrontendVerifyResult {
  ready: boolean
  reason?: string
  attempts?: number
  roundsUsed?: number
  screenshotPath?: string
}

/** Request-level execution policy for approval and project allowlist. */
export interface DevOrchestratorPolicyRequest {
  /** Require explicit approval before execution. */
  approvalRequired?: boolean
  /** Approval decision. Must be true when approvalRequired is true. */
  approvalGranted?: boolean
  /** Approval ticket or record reference for auditability. */
  approvalRef?: string
  /** Allowed project references. Selected projects must all resolve inside this set. */
  allowProjects?: string[]
  /** Idempotency key for replaying an already completed run result. */
  idempotencyKey?: string
  /** Maximum execution budget in milliseconds for one run. */
  maxRunMs?: number
}

/** One run request to orchestrate project work. */
export interface DevOrchestratorRequest {
  /** Human-readable task objective. */
  objective: string
  /** Project references (id/label/path). Omit to target every declared project. */
  projects?: string[]
  /** Optional branch override keyed by project id. */
  branchByProject?: Record<string, string>
  /** When true, compute only plan and dependency order. */
  dryRun?: boolean
  /** Optional request-level policy guard. */
  policy?: DevOrchestratorPolicyRequest
  /** Optional frontend verification step for one selected project. */
  frontendVerify?: DevOrchestratorFrontendVerifyRequest
}

/** Planned stage of projects with no intra-stage dependency. */
export interface DevOrchestratorStage {
  /** Zero-based stage index. */
  stage: number
  /** Project ids in this stage. */
  projects: ProjectId[]
}

/** Per-project execution result. */
export interface DevOrchestratorProjectResult {
  projectId: ProjectId
  stage: number
  status: 'done' | 'failed' | 'blocked'
  branch: string
  checkoutCreated?: boolean
  contracts?: number
  frontendVerify?: DevOrchestratorFrontendVerifyResult
  message?: string
}

/** One orchestration run result. */
export interface DevOrchestratorRunResult {
  objective: string
  dryRun: boolean
  stages: DevOrchestratorStage[]
  results: DevOrchestratorProjectResult[]
}

