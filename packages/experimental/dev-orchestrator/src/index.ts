/**
 * Development orchestrator over project-catalog, contract-index, and gitlab-client.
 * Plans and executes project DAG stages with bounded failure containment.
 *
 * @module @deepseek-ai/dsh-dev-orchestrator
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-project-catalog/src/index.ts'
import type {} from '@deepseek-ai/dsh-contract-index/src/index.ts'
import type {} from '@deepseek-ai/dsh-gitlab-client/src/index.ts'
import type {} from '@deepseek-ai/dsh-frontend-verify/src/index.ts'
import { CatalogError } from '@deepseek-ai/dsh-project-catalog/src/errors.ts'
import type { ProjectId, ResolvedProject } from '@deepseek-ai/dsh-project-catalog'
import type { FrontendVerifyService } from '@deepseek-ai/dsh-frontend-verify'
import { DevOrchestratorError } from './errors.ts'
import type {
  DevOrchestratorFrontendVerifyRequest,
  DevOrchestratorFrontendVerifyResult,
  DevOrchestratorPolicyRequest,
  DevOrchestratorProjectResult,
  DevOrchestratorRequest,
  DevOrchestratorRunResult,
  DevOrchestratorStage,
} from './types.ts'

export type { DevOrchestratorErrorCode } from './errors.ts'
export { DevOrchestratorError }
export type {
  DevOrchestratorFrontendVerifyRequest,
  DevOrchestratorFrontendVerifyResult,
  DevOrchestratorPolicyRequest,
  DevOrchestratorProjectResult,
  DevOrchestratorRequest,
  DevOrchestratorRunResult,
  DevOrchestratorStage,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    devOrchestrator: DevOrchestratorService
  }
}

/** Cordis plugin name. */
export const name = 'dev-orchestrator'
/** Required services. */
export const inject = ['projectCatalog', 'contractIndex', 'gitlabClient']

/** Runtime controls for one orchestration service instance. */
export interface Config {
  /** Maximum projects accepted in one run after dependency expansion. */
  maxProjectsPerRun?: number
  /** Verify GitLab credentials per host before executing stages. */
  verifyGitLabAuth?: boolean
  /** Maximum cached idempotent results kept in memory per service instance. */
  maxIdempotentResults?: number
  /** Optional absolute JSON file path for persisted idempotent run results. */
  idempotentStorePath?: string
}

/** Loader schema with defaults and generated configuration docs. */
export const Config: z<Config> = z.object({
  maxProjectsPerRun: z.number().step(1).min(1).default(16),
  verifyGitLabAuth: z.boolean().default(false),
  maxIdempotentResults: z.number().step(1).min(1).default(128),
  idempotentStorePath: z.string(),
})

/** Plans and executes a project dependency DAG for one development objective. */
export class DevOrchestratorService extends Service {
  static inject = ['projectCatalog', 'contractIndex', 'gitlabClient']
  static Config = Config

  private readonly config: Required<Config>
  private readonly inFlightIdempotencyKeys = new Set<string>()
  private readonly idempotentResults = new Map<string, DevOrchestratorRunResult>()
  private readonly persistencePath: string | undefined
  private persistenceLoaded: Promise<void> | undefined

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'devOrchestrator')
    if (config.idempotentStorePath !== undefined) {
      const trimmed = config.idempotentStorePath.trim()
      if (trimmed.length === 0) {
        throw new DevOrchestratorError('idempotentStorePath must not be empty when provided', 'DEV_ORCHESTRATOR_INVALID')
      }
      if (!isAbsolute(trimmed)) {
        throw new DevOrchestratorError('idempotentStorePath must be an absolute path', 'DEV_ORCHESTRATOR_INVALID')
      }
      this.persistencePath = trimmed
    }
    this.config = {
      maxProjectsPerRun: config.maxProjectsPerRun ?? 16,
      verifyGitLabAuth: config.verifyGitLabAuth ?? false,
      maxIdempotentResults: config.maxIdempotentResults ?? 128,
      idempotentStorePath: config.idempotentStorePath ?? '',
    }
  }

  /**
   * Plan run stages for a request without executing checkouts or indexing.
   * @param request - objective and optional project selection.
   * @returns ordered DAG stages.
   */
  plan(request: DevOrchestratorRequest): DevOrchestratorStage[] {
    ensureObjective(request.objective)
    const projects = this.resolveProjects(request.projects)
    return stagesOf(projects)
  }

  /**
   * Execute one orchestrated run with stage ordering and dependency containment.
   * @param request - objective and optional project selection.
   * @param signal - optional cancellation signal.
   * @returns stage plan and per-project results.
   */
  async run(request: DevOrchestratorRequest, signal?: AbortSignal): Promise<DevOrchestratorRunResult> {
    await this.ensurePersistenceLoaded()
    const stages = this.plan(request)
    const projectsById = new Map(this.resolveProjects(request.projects).map(project => [project.id, project] as const))
    this.enforcePolicy(request.policy, projectsById)
    const idempotencyKey = request.policy?.idempotencyKey?.trim()
    if (idempotencyKey !== undefined && idempotencyKey.length > 0) {
      const previous = this.idempotentResults.get(idempotencyKey)
      if (previous !== undefined) return cloneRunResult(previous)
      if (this.inFlightIdempotencyKeys.has(idempotencyKey)) {
        throw new DevOrchestratorError(
          `policy idempotencyKey "${idempotencyKey}" is already running`,
          'DEV_ORCHESTRATOR_INVALID',
        )
      }
      this.inFlightIdempotencyKeys.add(idempotencyKey)
    }
    const startedAt = Date.now()
    const maxRunMs = request.policy?.maxRunMs
    const runDeadline = maxRunMs === undefined ? undefined : startedAt + maxRunMs
    const frontendVerifyTarget = request.frontendVerify === undefined
      ? undefined
      : this.resolveProject(request.frontendVerify.project).id
    try {
      if (this.config.verifyGitLabAuth) {
        await this.withRunBudget(
          runDeadline,
          maxRunMs,
          'gitlab host verification',
          async () => this.verifyHosts([...projectsById.values()], signal),
        )
      }
      const results: DevOrchestratorProjectResult[] = []
      const status = new Map<string, 'done' | 'failed' | 'blocked'>()
      for (const stage of stages) {
        for (const projectId of stage.projects) {
          const project = projectsById.get(projectId)
          if (project === undefined) continue
          const blocked = project.dependsOn.some(dependency => {
            const value = status.get(dependency)
            return value === 'failed' || value === 'blocked'
          })
          if (blocked) {
            status.set(projectId, 'blocked')
            results.push({
              projectId,
              stage: stage.stage,
              status: 'blocked',
              branch: request.branchByProject?.[projectId] ?? project.defaultBranch,
              message: 'dependency failed or blocked',
            })
            continue
          }
          const branch = request.branchByProject?.[projectId] ?? project.defaultBranch
          if (request.dryRun === true) {
            status.set(projectId, 'done')
            results.push({ projectId, stage: stage.stage, status: 'done', branch, message: 'dry-run plan only' })
            continue
          }
          try {
            this.assertRunBudget(runDeadline, maxRunMs, 'project execution')
            const checkout = await this.withRunBudget(
              runDeadline,
              maxRunMs,
              `checkout for project "${projectId}"`,
              async () => this.ctx.projectCatalog.ensureCheckout(projectId, { branch }, signal),
            )
            this.assertRunBudget(runDeadline, maxRunMs, `contract indexing for project "${projectId}"`)
            const indexed = project.contracts === undefined ? undefined : this.ctx.contractIndex.indexProject(projectId).contracts.length
            const frontendVerify = request.frontendVerify !== undefined && frontendVerifyTarget === projectId
              ? await this.withRunBudget(
                runDeadline,
                maxRunMs,
                `frontend verification for project "${projectId}"`,
                async () => this.runFrontendVerify(projectId, request.frontendVerify!, signal),
              )
              : undefined
            if (frontendVerify !== undefined && !frontendVerify.ready) {
              throw new DevOrchestratorError(
                `frontend verification failed for project "${projectId}": ${frontendVerify.reason ?? 'unknown reason'}`,
                'DEV_ORCHESTRATOR_INVALID',
              )
            }
            status.set(projectId, 'done')
            results.push({
              projectId,
              stage: stage.stage,
              status: 'done',
              branch,
              checkoutCreated: checkout.created,
              ...indexed === undefined ? {} : { contracts: indexed },
              ...frontendVerify === undefined ? {} : { frontendVerify },
            })
          } catch (error) {
            status.set(projectId, 'failed')
            results.push({
              projectId,
              stage: stage.stage,
              status: 'failed',
              branch,
              message: error instanceof Error ? error.message : String(error),
            })
          }
        }
      }
      const runResult = {
        objective: request.objective,
        dryRun: request.dryRun === true,
        stages,
        results,
      } satisfies DevOrchestratorRunResult
      if (idempotencyKey !== undefined && idempotencyKey.length > 0) {
        this.rememberIdempotentResult(idempotencyKey, cloneRunResult(runResult))
        await this.persistIdempotentResults()
      }
      return runResult
    } finally {
      if (idempotencyKey !== undefined && idempotencyKey.length > 0) {
        this.inFlightIdempotencyKeys.delete(idempotencyKey)
      }
    }
  }

  private resolveProjects(requested: readonly string[] | undefined): ResolvedProject[] {
    const selected = requested === undefined || requested.length === 0
      ? this.ctx.projectCatalog.list().map(project => this.ctx.projectCatalog.get(project.id))
      : requested.map(reference => this.resolveProject(reference))
    const withDependencies = expandDependencies(this.ctx, selected)
    if (withDependencies.length > this.config.maxProjectsPerRun) {
      throw new DevOrchestratorError(
        `dev-orchestrator selected ${withDependencies.length} projects, exceeds maxProjectsPerRun ${this.config.maxProjectsPerRun}`,
        'DEV_ORCHESTRATOR_INVALID',
      )
    }
    return withDependencies
  }

  private resolveProject(reference: string): ResolvedProject {
    const trimmed = reference.trim()
    if (trimmed.length === 0) {
      throw new DevOrchestratorError('project reference must not be empty', 'DEV_ORCHESTRATOR_INVALID')
    }
    try {
      return this.ctx.projectCatalog.get(trimmed)
    } catch (error) {
      if (!(error instanceof CatalogError) || error.code !== 'PROJECT_NOT_FOUND') throw error
    }
    try {
      const resolved = this.ctx.projectCatalog.resolve(trimmed)
      if (resolved === undefined) {
        throw new DevOrchestratorError(`no declared project matches "${trimmed}"`, 'DEV_ORCHESTRATOR_PROJECT_NOT_FOUND')
      }
      return resolved
    } catch (error) {
      if (error instanceof CatalogError && error.code === 'PROJECT_AMBIGUOUS') {
        throw new DevOrchestratorError(error.message, 'DEV_ORCHESTRATOR_PROJECT_AMBIGUOUS', { cause: error })
      }
      throw error
    }
  }

  private async verifyHosts(projects: readonly ResolvedProject[], signal?: AbortSignal): Promise<void> {
    const hosts = [...new Set(projects.map(project => project.gitlabHost))]
    for (const host of hosts) {
      await this.ctx.gitlabClient.rest({ host, path: 'user' }, signal)
    }
  }

  private enforcePolicy(
    policy: DevOrchestratorPolicyRequest | undefined,
    projectsById: ReadonlyMap<ProjectId, ResolvedProject>,
  ): void {
    if (policy === undefined) return
    if (policy.approvalRequired === true && policy.approvalGranted !== true) {
      throw new DevOrchestratorError(
        'policy requires explicit approval before execution',
        'DEV_ORCHESTRATOR_INVALID',
      )
    }
    if (policy.approvalGranted === true && (policy.approvalRef === undefined || policy.approvalRef.trim().length === 0)) {
      throw new DevOrchestratorError(
        'policy approvalRef must be set when approvalGranted is true',
        'DEV_ORCHESTRATOR_INVALID',
      )
    }
    if (policy.allowProjects === undefined) return
    if (policy.allowProjects.length === 0) {
      throw new DevOrchestratorError('policy allowProjects must not be empty when provided', 'DEV_ORCHESTRATOR_INVALID')
    }
    const allowed = new Set(policy.allowProjects.map(reference => this.resolveProject(reference).id))
    const denied = [...projectsById.keys()].filter(projectId => !allowed.has(projectId)).sort()
    if (denied.length > 0) {
      throw new DevOrchestratorError(
        `policy allowProjects denies selected projects: ${denied.join(', ')}`,
        'DEV_ORCHESTRATOR_INVALID',
      )
    }
    if (policy.idempotencyKey !== undefined && policy.idempotencyKey.trim().length === 0) {
      throw new DevOrchestratorError('policy idempotencyKey must not be empty when provided', 'DEV_ORCHESTRATOR_INVALID')
    }
    if (policy.maxRunMs !== undefined) {
      if (!Number.isSafeInteger(policy.maxRunMs) || policy.maxRunMs <= 0) {
        throw new DevOrchestratorError('policy maxRunMs must be a positive integer', 'DEV_ORCHESTRATOR_INVALID')
      }
    }
  }

  private assertRunBudget(runDeadline: number | undefined, maxRunMs: number | undefined, scope: string): void {
    if (runDeadline === undefined || maxRunMs === undefined) return
    if (Date.now() <= runDeadline) return
    throw new DevOrchestratorError(
      `policy maxRunMs budget exhausted before ${scope} (${String(maxRunMs)} ms)`,
      'DEV_ORCHESTRATOR_INVALID',
    )
  }

  private async withRunBudget<T>(
    runDeadline: number | undefined,
    maxRunMs: number | undefined,
    scope: string,
    work: () => Promise<T>,
  ): Promise<T> {
    if (runDeadline === undefined || maxRunMs === undefined) return await work()
    this.assertRunBudget(runDeadline, maxRunMs, scope)
    const remaining = runDeadline - Date.now()
    if (remaining <= 0) this.assertRunBudget(runDeadline, maxRunMs, scope)
    return await new Promise<T>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new DevOrchestratorError(
          `policy maxRunMs budget exhausted during ${scope} (${String(maxRunMs)} ms)`,
          'DEV_ORCHESTRATOR_INVALID',
        ))
      }, remaining)
      work().then(value => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }, error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      })
    })
  }

  private rememberIdempotentResult(key: string, result: DevOrchestratorRunResult): void {
    if (this.idempotentResults.has(key)) this.idempotentResults.delete(key)
    this.idempotentResults.set(key, result)
    while (this.idempotentResults.size > this.config.maxIdempotentResults) {
      const oldest = this.idempotentResults.keys().next().value
      if (typeof oldest !== 'string') break
      this.idempotentResults.delete(oldest)
    }
  }

  private async ensurePersistenceLoaded(): Promise<void> {
    if (this.persistencePath === undefined) return
    if (this.persistenceLoaded !== undefined) return await this.persistenceLoaded
    this.persistenceLoaded = this.loadPersistedIdempotentResults()
    await this.persistenceLoaded
  }

  private async loadPersistedIdempotentResults(): Promise<void> {
    const path = this.persistencePath
    if (path === undefined) return
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw new DevOrchestratorError(
        `failed to read idempotent result store at ${JSON.stringify(path)}`,
        'DEV_ORCHESTRATOR_PERSISTENCE',
        { cause: error as Error },
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch (error) {
      throw new DevOrchestratorError(
        `failed to parse idempotent result store at ${JSON.stringify(path)} as JSON`,
        'DEV_ORCHESTRATOR_PERSISTENCE',
        { cause: error as Error },
      )
    }
    const entries = persistedEntriesOf(parsed)
    for (const [key, result] of entries) {
      this.rememberIdempotentResult(key, result)
    }
  }

  private async persistIdempotentResults(): Promise<void> {
    const path = this.persistencePath
    if (path === undefined) return
    const payload = JSON.stringify({
      version: 1,
      entries: [...this.idempotentResults.entries()],
    })
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, `${payload}\n`, 'utf8')
    } catch (error) {
      throw new DevOrchestratorError(
        `failed to write idempotent result store at ${JSON.stringify(path)}`,
        'DEV_ORCHESTRATOR_PERSISTENCE',
        { cause: error as Error },
      )
    }
  }

  private async runFrontendVerify(
    projectId: ProjectId,
    request: DevOrchestratorFrontendVerifyRequest,
    signal?: AbortSignal,
  ): Promise<DevOrchestratorFrontendVerifyResult> {
    const frontendVerify = this.ctx.get('frontendVerify') as FrontendVerifyService | undefined
    if (frontendVerify === undefined) {
      throw new DevOrchestratorError(
        'frontendVerify service is not mounted; enable @deepseek-ai/dsh-frontend-verify before using request.frontendVerify',
        'DEV_ORCHESTRATOR_INVALID',
      )
    }
    const session = await frontendVerify.start({ project: projectId, url: request.url }, signal)
    try {
      const verified = request.repairCommands !== undefined && request.repairCommands.length > 0
        ? await frontendVerify.verifyWithRepair({
          id: session.id,
          ...request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs },
          ...request.intervalMs === undefined ? {} : { intervalMs: request.intervalMs },
          ...request.consoleErrorPattern === undefined ? {} : { consoleErrorPattern: request.consoleErrorPattern },
          ...request.networkErrorPattern === undefined ? {} : { networkErrorPattern: request.networkErrorPattern },
          repairCommands: request.repairCommands,
          ...request.maxRepairRounds === undefined ? {} : { maxRepairRounds: request.maxRepairRounds },
          ...request.repairTimeoutMs === undefined ? {} : { repairTimeoutMs: request.repairTimeoutMs },
        }, signal)
        : await frontendVerify.probe({
          id: session.id,
          ...request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs },
          ...request.intervalMs === undefined ? {} : { intervalMs: request.intervalMs },
          ...request.consoleErrorPattern === undefined ? {} : { consoleErrorPattern: request.consoleErrorPattern },
          ...request.networkErrorPattern === undefined ? {} : { networkErrorPattern: request.networkErrorPattern },
        }, signal)
      const screenshotPath = request.screenshot === undefined || !verified.ready
        ? undefined
        : (await frontendVerify.captureScreenshot({
          id: session.id,
          command: request.screenshot.command,
          outputPath: request.screenshot.outputPath,
          ...request.screenshot.timeoutMs === undefined ? {} : { timeoutMs: request.screenshot.timeoutMs },
        }, signal)).outputPath
      return {
        ready: verified.ready,
        ...'reason' in verified && typeof verified.reason === 'string' ? { reason: verified.reason } : {},
        ...'attempts' in verified && typeof verified.attempts === 'number' ? { attempts: verified.attempts } : {},
        ...'roundsUsed' in verified && typeof verified.roundsUsed === 'number' ? { roundsUsed: verified.roundsUsed } : {},
        ...screenshotPath === undefined ? {} : { screenshotPath },
      }
    } finally {
      await frontendVerify.stop(session.id)
    }
  }
}

function ensureObjective(objective: string): void {
  if (objective.trim().length === 0) {
    throw new DevOrchestratorError('objective must not be empty', 'DEV_ORCHESTRATOR_INVALID')
  }
}

function expandDependencies(ctx: Context, selected: readonly ResolvedProject[]): ResolvedProject[] {
  const map = new Map<string, ResolvedProject>()
  const visit = (project: ResolvedProject): void => {
    if (map.has(project.id)) return
    map.set(project.id, project)
    for (const dependency of project.dependsOn) visit(ctx.projectCatalog.get(dependency))
  }
  for (const project of selected) visit(project)
  return [...map.values()]
}

function stagesOf(projects: readonly ResolvedProject[]): DevOrchestratorStage[] {
  const selected = new Map(projects.map(project => [project.id, project] as const))
  const inDegree = new Map<ProjectId, number>()
  const next = new Map<ProjectId, ProjectId[]>()
  for (const project of projects) {
    const dependencies = project.dependsOn.filter(dependency => selected.has(dependency))
    inDegree.set(project.id, dependencies.length)
    for (const dependency of dependencies) {
      const list = next.get(dependency) ?? []
      list.push(project.id)
      next.set(dependency, list)
    }
  }
  const stages: DevOrchestratorStage[] = []
  let frontier = [...inDegree.entries()].filter(([, value]) => value === 0).map(([id]) => id).sort()
  let visited = 0
  while (frontier.length > 0) {
    const current = frontier
    stages.push({ stage: stages.length, projects: current })
    const upcoming = new Set<ProjectId>()
    for (const id of current) {
      visited += 1
      for (const follower of next.get(id) ?? []) {
        const degree = (inDegree.get(follower) ?? 0) - 1
        inDegree.set(follower, degree)
        if (degree === 0) upcoming.add(follower)
      }
    }
    frontier = [...upcoming].sort()
  }
  if (visited !== projects.length) {
    const unresolved = [...inDegree.entries()].filter(([, value]) => value > 0).map(([id]) => id).sort()
    throw new DevOrchestratorError(
      `project dependencies contain a cycle in orchestrator selection: ${unresolved.join(', ')}`,
      'DEV_ORCHESTRATOR_PROJECT_CYCLE',
    )
  }
  return stages
}

function cloneRunResult(result: DevOrchestratorRunResult): DevOrchestratorRunResult {
  return {
    objective: result.objective,
    dryRun: result.dryRun,
    stages: result.stages.map(stage => ({ stage: stage.stage, projects: [...stage.projects] })),
    results: result.results.map(entry => ({
      ...entry,
      ...(entry.frontendVerify === undefined
        ? {}
        : { frontendVerify: { ...entry.frontendVerify } }),
    })),
  }
}

function persistedEntriesOf(value: unknown): Array<readonly [string, DevOrchestratorRunResult]> {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.entries)) {
    throw new DevOrchestratorError(
      'idempotent result store must be an object with version 1 and array entries',
      'DEV_ORCHESTRATOR_PERSISTENCE',
    )
  }
  const entries: Array<readonly [string, DevOrchestratorRunResult]> = []
  for (const rawEntry of value.entries) {
    if (!Array.isArray(rawEntry) || rawEntry.length !== 2 || typeof rawEntry[0] !== 'string') {
      throw new DevOrchestratorError('idempotent result store entry must be [string, runResult]', 'DEV_ORCHESTRATOR_PERSISTENCE')
    }
    entries.push([rawEntry[0], runResultOf(rawEntry[1])] as const)
  }
  return entries
}

function runResultOf(value: unknown): DevOrchestratorRunResult {
  if (!isRecord(value) || typeof value.objective !== 'string' || typeof value.dryRun !== 'boolean'
    || !Array.isArray(value.stages) || !Array.isArray(value.results)) {
    throw new DevOrchestratorError('idempotent result store has invalid run result entry', 'DEV_ORCHESTRATOR_PERSISTENCE')
  }
  const stages: DevOrchestratorStage[] = value.stages.map(stageOf)
  const results: DevOrchestratorProjectResult[] = value.results.map(projectResultOf)
  return {
    objective: value.objective,
    dryRun: value.dryRun,
    stages,
    results,
  }
}

function stageOf(value: unknown): DevOrchestratorStage {
  if (!isRecord(value) || typeof value.stage !== 'number' || !Number.isSafeInteger(value.stage) || value.stage < 0
    || !Array.isArray(value.projects) || !value.projects.every(item => typeof item === 'string')) {
    throw new DevOrchestratorError('idempotent result store has invalid stage entry', 'DEV_ORCHESTRATOR_PERSISTENCE')
  }
  return { stage: value.stage, projects: [...value.projects] as ProjectId[] }
}

function projectResultOf(value: unknown): DevOrchestratorProjectResult {
  if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.stage !== 'number' || !Number.isSafeInteger(value.stage)
    || (value.status !== 'done' && value.status !== 'failed' && value.status !== 'blocked')
    || typeof value.branch !== 'string') {
    throw new DevOrchestratorError('idempotent result store has invalid project result entry', 'DEV_ORCHESTRATOR_PERSISTENCE')
  }
  return {
    projectId: value.projectId as ProjectId,
    stage: value.stage,
    status: value.status,
    branch: value.branch,
    ...typeof value.checkoutCreated === 'boolean' ? { checkoutCreated: value.checkoutCreated } : {},
    ...typeof value.contracts === 'number' && Number.isSafeInteger(value.contracts) && value.contracts >= 0
      ? { contracts: value.contracts }
      : {},
    ...typeof value.message === 'string' ? { message: value.message } : {},
    ...value.frontendVerify === undefined ? {} : { frontendVerify: frontendVerifyResultOf(value.frontendVerify) },
  }
}

function frontendVerifyResultOf(value: unknown): DevOrchestratorFrontendVerifyResult {
  if (!isRecord(value) || typeof value.ready !== 'boolean') {
    throw new DevOrchestratorError('idempotent result store has invalid frontend verify result entry', 'DEV_ORCHESTRATOR_PERSISTENCE')
  }
  return {
    ready: value.ready,
    ...typeof value.reason === 'string' ? { reason: value.reason } : {},
    ...typeof value.attempts === 'number' && Number.isSafeInteger(value.attempts) && value.attempts >= 0 ? { attempts: value.attempts } : {},
    ...typeof value.roundsUsed === 'number' && Number.isSafeInteger(value.roundsUsed) && value.roundsUsed >= 0 ? { roundsUsed: value.roundsUsed } : {},
    ...typeof value.screenshotPath === 'string' ? { screenshotPath: value.screenshotPath } : {},
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export default DevOrchestratorService

