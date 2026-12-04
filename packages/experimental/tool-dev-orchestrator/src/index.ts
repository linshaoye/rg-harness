/**
 * Model-facing tools over `ctx.devOrchestrator`.
 * @module @deepseek-ai/dsh-tool-dev-orchestrator
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ToolDevOrchestratorError } from './errors.ts'

export { ToolDevOrchestratorError, type ToolDevOrchestratorErrorCode } from './errors.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-dev-orchestrator'
/** Required services. */
export const inject = ['tools', 'devOrchestrator']

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

interface BranchOverrideInput {
  project: string
  branch: string
}

interface FrontendVerifyInput {
  project: string
  url: string
  timeoutMs?: number
  intervalMs?: number
  consoleErrorPattern?: string
  networkErrorPattern?: string
  repairCommands?: string[]
  maxRepairRounds?: number
  repairTimeoutMs?: number
  screenshot?: {
    command: string
    outputPath: string
    timeoutMs?: number
  }
}

interface DevPlanRequest {
  objective: string
  projects?: string[]
}

interface DevRunRequest extends DevPlanRequest {
  branches?: BranchOverrideInput[]
  dryRun?: boolean
  policy?: {
    approvalRequired?: boolean
    approvalGranted?: boolean
    approvalRef?: string
    allowProjects?: string[]
    idempotencyKey?: string
    maxRunMs?: number
  }
  frontendVerify?: FrontendVerifyInput
}

interface DevOrchestratorLike {
  plan(request: { objective: string; projects?: string[] }): unknown
  run(
    request: {
      objective: string
      projects?: string[]
      branchByProject?: Record<string, string>
      dryRun?: boolean
      policy?: {
        approvalRequired?: boolean
        approvalGranted?: boolean
        approvalRef?: string
        allowProjects?: string[]
        idempotencyKey?: string
        maxRunMs?: number
      }
      frontendVerify?: FrontendVerifyInput
    },
    signal?: AbortSignal,
  ): Promise<unknown>
}

/**
 * Register development orchestration tools.
 * @param ctx - tool registry and development orchestrator service.
 */
export function apply(ctx: Context): void {
  const orchestrator = devOrchestratorOf(ctx)

  ctx.tools.register(defineTool({
    name: 'dev_plan',
    description: 'Plan staged DAG execution order across declared development projects.',
    parameters: {
      objective: { type: 'string', required: true, description: 'Task objective for this orchestration request.' },
      projects: { type: 'array', items: { type: 'string' }, description: 'Optional project references. Omit to include all declared projects.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async args => {
      const request = args as unknown as DevPlanRequest
      const result = orchestrator.plan({
        objective: requiredString(request.objective, 'objective'),
        ...request.projects === undefined ? {} : { projects: normalizeProjects(request.projects) },
      })
      return JSON.stringify({ objective: request.objective, stages: result })
    },
    presentCall: args => ({ card: 'generic', title: 'dev_plan', rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'dev_run',
    description: 'Execute staged development orchestration with optional branch overrides and frontend verification.',
    parameters: {
      objective: { type: 'string', required: true, description: 'Task objective for this orchestration request.' },
      projects: { type: 'array', items: { type: 'string' }, description: 'Optional project references. Omit to include all declared projects.' },
      branches: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            project: { type: 'string', required: true, description: 'Project reference.' },
            branch: { type: 'string', required: true, description: 'Target branch override for that project.' },
          },
        },
        description: 'Optional project-branch override entries.',
      },
      dryRun: { type: 'boolean', description: 'When true, only plan and dependency order are executed.' },
      policy: {
        type: 'object',
        additionalProperties: false,
        properties: {
          approvalRequired: { type: 'boolean', description: 'Require explicit approval before execution.' },
          approvalGranted: { type: 'boolean', description: 'Approval decision for this execution.' },
          approvalRef: { type: 'string', description: 'Approval ticket or record reference.' },
          allowProjects: { type: 'array', items: { type: 'string' }, description: 'Allowed project references.' },
          idempotencyKey: { type: 'string', description: 'Idempotency key for replaying an already completed run.' },
          maxRunMs: { type: 'integer', description: 'Maximum execution budget in milliseconds for one run.' },
        },
        description: 'Optional request-level guard policy.',
      },
      frontendVerify: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', required: true, description: 'Project reference where frontend verification runs.' },
          url: { type: 'string', required: true, description: 'Readiness URL for frontend verification.' },
          timeoutMs: { type: 'integer', description: 'Probe timeout in milliseconds.' },
          intervalMs: { type: 'integer', description: 'Probe interval in milliseconds.' },
          consoleErrorPattern: { type: 'string', description: 'Regex pattern to detect console errors in output tail.' },
          networkErrorPattern: { type: 'string', description: 'Regex pattern to detect network errors in output tail.' },
          repairCommands: { type: 'array', items: { type: 'string' }, description: 'Optional bounded repair commands.' },
          maxRepairRounds: { type: 'integer', description: 'Maximum repair rounds when repairCommands are provided.' },
          repairTimeoutMs: { type: 'integer', description: 'Timeout per repair command in milliseconds.' },
          screenshot: {
            type: 'object',
            additionalProperties: false,
            properties: {
              command: { type: 'string', required: true, description: 'Screenshot shell command.' },
              outputPath: { type: 'string', required: true, description: 'Screenshot output path.' },
              timeoutMs: { type: 'integer', description: 'Screenshot command timeout in milliseconds.' },
            },
            description: 'Optional screenshot capture after verification succeeds.',
          },
        },
        description: 'Optional frontend verification attached to this run.',
      },
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      const request = args as unknown as DevRunRequest
      const result = await orchestrator.run({
        objective: requiredString(request.objective, 'objective'),
        ...request.projects === undefined ? {} : { projects: normalizeProjects(request.projects) },
        ...request.branches === undefined ? {} : { branchByProject: branchByProject(request.branches) },
        ...request.dryRun === undefined ? {} : { dryRun: request.dryRun },
        ...request.policy === undefined ? {} : { policy: normalizePolicy(request.policy) },
        ...request.frontendVerify === undefined ? {} : { frontendVerify: normalizeFrontendVerify(request.frontendVerify) },
      }, exec.signal)
      return JSON.stringify(result)
    },
    presentCall: args => ({ card: 'generic', title: 'dev_run', rawInput: args }),
  }))
}

function devOrchestratorOf(ctx: Context): DevOrchestratorLike {
  return (ctx as Context & { devOrchestrator: DevOrchestratorLike }).devOrchestrator
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new ToolDevOrchestratorError(`${name} must be a string`, 'TOOL_DEV_ORCHESTRATOR_INVALID')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new ToolDevOrchestratorError(`${name} must not be empty`, 'TOOL_DEV_ORCHESTRATOR_INVALID')
  return trimmed
}

function normalizeProjects(value: unknown): string[] {
  if (!Array.isArray(value)) throw new ToolDevOrchestratorError('projects must be an array', 'TOOL_DEV_ORCHESTRATOR_INVALID')
  return value.map((project, index) => requiredString(project, `projects[${String(index)}]`))
}

function branchByProject(value: unknown): Record<string, string> {
  if (!Array.isArray(value)) throw new ToolDevOrchestratorError('branches must be an array', 'TOOL_DEV_ORCHESTRATOR_INVALID')
  const map: Record<string, string> = {}
  for (const [index, raw] of value.entries()) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new ToolDevOrchestratorError(`branches[${String(index)}] must be an object`, 'TOOL_DEV_ORCHESTRATOR_INVALID')
    }
    const row = raw as Partial<BranchOverrideInput>
    const project = requiredString(row.project, `branches[${String(index)}].project`)
    const branch = requiredString(row.branch, `branches[${String(index)}].branch`)
    map[project] = branch
  }
  return map
}

function normalizeFrontendVerify(value: unknown): FrontendVerifyInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolDevOrchestratorError('frontendVerify must be an object', 'TOOL_DEV_ORCHESTRATOR_INVALID')
  }
  const row = value as Partial<FrontendVerifyInput>
  const normalized: FrontendVerifyInput = {
    project: requiredString(row.project, 'frontendVerify.project'),
    url: requiredString(row.url, 'frontendVerify.url'),
  }
  if (row.timeoutMs !== undefined) normalized.timeoutMs = positiveInteger(row.timeoutMs, 'frontendVerify.timeoutMs')
  if (row.intervalMs !== undefined) normalized.intervalMs = positiveInteger(row.intervalMs, 'frontendVerify.intervalMs')
  if (row.consoleErrorPattern !== undefined) normalized.consoleErrorPattern = requiredString(row.consoleErrorPattern, 'frontendVerify.consoleErrorPattern')
  if (row.networkErrorPattern !== undefined) normalized.networkErrorPattern = requiredString(row.networkErrorPattern, 'frontendVerify.networkErrorPattern')
  if (row.repairCommands !== undefined) {
    if (!Array.isArray(row.repairCommands) || row.repairCommands.length === 0) {
      throw new ToolDevOrchestratorError('frontendVerify.repairCommands must be a non-empty array', 'TOOL_DEV_ORCHESTRATOR_INVALID')
    }
    normalized.repairCommands = row.repairCommands.map((command, index) =>
      requiredString(command, `frontendVerify.repairCommands[${String(index)}]`))
  }
  if (row.maxRepairRounds !== undefined) normalized.maxRepairRounds = nonNegativeInteger(row.maxRepairRounds, 'frontendVerify.maxRepairRounds')
  if (row.repairTimeoutMs !== undefined) normalized.repairTimeoutMs = positiveInteger(row.repairTimeoutMs, 'frontendVerify.repairTimeoutMs')
  if (row.screenshot !== undefined) {
    if (typeof row.screenshot !== 'object' || row.screenshot === null || Array.isArray(row.screenshot)) {
      throw new ToolDevOrchestratorError('frontendVerify.screenshot must be an object', 'TOOL_DEV_ORCHESTRATOR_INVALID')
    }
    const screenshot = row.screenshot as { command?: unknown; outputPath?: unknown; timeoutMs?: unknown }
    normalized.screenshot = {
      command: requiredString(screenshot.command, 'frontendVerify.screenshot.command'),
      outputPath: requiredString(screenshot.outputPath, 'frontendVerify.screenshot.outputPath'),
      ...screenshot.timeoutMs === undefined ? {} : { timeoutMs: positiveInteger(screenshot.timeoutMs, 'frontendVerify.screenshot.timeoutMs') },
    }
  }
  return normalized
}

function normalizePolicy(value: unknown): {
  approvalRequired?: boolean
  approvalGranted?: boolean
  approvalRef?: string
  allowProjects?: string[]
  idempotencyKey?: string
  maxRunMs?: number
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolDevOrchestratorError('policy must be an object', 'TOOL_DEV_ORCHESTRATOR_INVALID')
  }
  const row = value as {
    approvalRequired?: unknown
    approvalGranted?: unknown
    approvalRef?: unknown
    allowProjects?: unknown
    idempotencyKey?: unknown
    maxRunMs?: unknown
  }
  const normalized: {
    approvalRequired?: boolean
    approvalGranted?: boolean
    approvalRef?: string
    allowProjects?: string[]
    idempotencyKey?: string
    maxRunMs?: number
  } = {}
  if (row.approvalRequired !== undefined) normalized.approvalRequired = requiredBoolean(row.approvalRequired, 'policy.approvalRequired')
  if (row.approvalGranted !== undefined) normalized.approvalGranted = requiredBoolean(row.approvalGranted, 'policy.approvalGranted')
  if (row.approvalRef !== undefined) normalized.approvalRef = requiredString(row.approvalRef, 'policy.approvalRef')
  if (row.allowProjects !== undefined) normalized.allowProjects = normalizeProjects(row.allowProjects)
  if (row.idempotencyKey !== undefined) normalized.idempotencyKey = requiredString(row.idempotencyKey, 'policy.idempotencyKey')
  if (row.maxRunMs !== undefined) normalized.maxRunMs = positiveInteger(row.maxRunMs, 'policy.maxRunMs')
  return normalized
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ToolDevOrchestratorError(`${name} must be a positive integer`, 'TOOL_DEV_ORCHESTRATOR_INVALID')
  }
  return value
}

function nonNegativeInteger(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ToolDevOrchestratorError(`${name} must be a non-negative integer`, 'TOOL_DEV_ORCHESTRATOR_INVALID')
  }
  return value
}

function requiredBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ToolDevOrchestratorError(`${name} must be a boolean`, 'TOOL_DEV_ORCHESTRATOR_INVALID')
  }
  return value
}

