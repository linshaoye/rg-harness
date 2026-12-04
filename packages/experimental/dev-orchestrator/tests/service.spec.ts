import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ProjectId, ProjectSummary, ResolvedProject } from '@deepseek-ai/dsh-project-catalog/src/types.ts'
import DevOrchestratorService, { DevOrchestratorError } from '../src/index.ts'

class FakeProjectCatalog extends Service {
  static latest: FakeProjectCatalog | undefined

  readonly projects: ResolvedProject[]
  readonly options: { checkoutDelayMs?: number }

  constructor(
    ctx: Context,
    config: { projects: ResolvedProject[]; checkoutDelayMs?: number },
  ) {
    super(ctx, 'projectCatalog')
    FakeProjectCatalog.latest = this
    this.projects = config.projects
    this.options = {
      ...config.checkoutDelayMs === undefined ? {} : { checkoutDelayMs: config.checkoutDelayMs },
    }
  }

  readonly ensured: string[] = []

  list(): ProjectSummary[] {
    return this.projects.map(project => ({
      id: project.id,
      label: project.label,
      layer: project.layer,
      gitlabPath: project.gitlabPath,
      repositoryUrl: `https://${project.gitlabHost}/${project.gitlabPath}.git`,
      defaultBranch: project.defaultBranch,
      localPath: project.localPath,
      present: true,
    }))
  }

  get(id: string): ResolvedProject {
    const project = this.projects.find(candidate => candidate.id === id)
    if (project === undefined) throw new Error(`unknown project ${id}`)
    return project
  }

  resolve(text: string): ResolvedProject | undefined {
    const needle = text.trim().toLowerCase()
    return this.projects.find(project => project.label.toLowerCase() === needle || project.gitlabPath.toLowerCase().includes(needle))
  }

  async ensureCheckout(id: string, options: { branch?: string } = {}): Promise<{ created: boolean; branch: string }> {
    if (this.options.checkoutDelayMs !== undefined && this.options.checkoutDelayMs > 0) {
      await sleep(this.options.checkoutDelayMs)
    }
    this.ensured.push(id)
    return { created: false, branch: options.branch ?? this.get(id).defaultBranch }
  }
}

class FakeContractIndex extends Service {
  static latest: FakeContractIndex | undefined

  readonly config: { counts: Record<string, number>; failProjectId?: string }

  constructor(ctx: Context, config: { counts: Record<string, number>; failProjectId?: string }) {
    super(ctx, 'contractIndex')
    FakeContractIndex.latest = this
    this.config = config
  }

  readonly indexed: string[] = []

  indexProject(projectId: string): { contracts: unknown[] } {
    this.indexed.push(projectId)
    if (this.config.failProjectId === projectId) throw new Error(`index failed for ${projectId}`)
    return { contracts: new Array(this.config.counts[projectId] ?? 0).fill({}) }
  }
}

class FakeGitlabClient extends Service {
  static latest: FakeGitlabClient | undefined

  constructor(ctx: Context) {
    super(ctx, 'gitlabClient')
    FakeGitlabClient.latest = this
  }

  readonly probes: string[] = []

  async rest(request: { host: string; path: string }): Promise<{ id: number }> {
    this.probes.push(`${request.host}:${request.path}`)
    return { id: 1 }
  }
}

class FakeFrontendVerify extends Service {
  static latest: FakeFrontendVerify | undefined

  constructor(
    ctx: Context,
    readonly options: { failProjectId?: string; screenshotPath?: string } = {},
  ) {
    super(ctx, 'frontendVerify')
    FakeFrontendVerify.latest = this
  }

  readonly startedProjects: string[] = []
  readonly stoppedSessions: string[] = []
  readonly repairedSessions: string[] = []
  readonly screenshotSessions: string[] = []
  private nextId = 1
  private readonly sessionProject = new Map<string, string>()

  async start(request: { project: string; url: string }): Promise<{ id: string }> {
    const id = `fv-${String(this.nextId)}`
    this.nextId += 1
    this.startedProjects.push(`${request.project}:${request.url}`)
    this.sessionProject.set(id, request.project)
    return { id }
  }

  async probe(request: { id: string }): Promise<{ ready: boolean; attempts: number; reason?: string }> {
    const projectId = this.sessionProject.get(request.id)
    if (projectId === this.options.failProjectId) return { ready: false, attempts: 2, reason: 'timeout' }
    return { ready: true, attempts: 2 }
  }

  async verifyWithRepair(request: { id: string }): Promise<{ ready: boolean; roundsUsed: number; finalReason: string }> {
    this.repairedSessions.push(request.id)
    const projectId = this.sessionProject.get(request.id)
    if (projectId === this.options.failProjectId) return { ready: false, roundsUsed: 1, finalReason: 'repair-budget-exhausted' }
    return { ready: true, roundsUsed: 1, finalReason: 'probe-ready' }
  }

  async captureScreenshot(request: { id: string; outputPath: string }): Promise<{ outputPath: string }> {
    this.screenshotSessions.push(request.id)
    return { outputPath: this.options.screenshotPath ?? request.outputPath }
  }

  async stop(id: string): Promise<void> {
    this.stoppedSessions.push(id)
    this.sessionProject.delete(id)
  }
}

async function mounted(options: {
  failContractProjectId?: string
  verifyGitLabAuth?: boolean
  mountFrontendVerify?: boolean
  failFrontendVerifyProjectId?: string
  checkoutDelayMs?: number
  maxIdempotentResults?: number
  idempotentStorePath?: string
} = {}) {
  const projects = [
    project('mdc', []),
    project('appserver', ['mdc']),
    project('frontend', ['appserver']),
  ]
  const ctx = new Context()
  await ctx.plugin(FakeProjectCatalog, { projects, ...options.checkoutDelayMs === undefined ? {} : { checkoutDelayMs: options.checkoutDelayMs } })
  await ctx.plugin(FakeContractIndex, {
    counts: { mdc: 3, appserver: 5, frontend: 2 },
    ...options.failContractProjectId === undefined ? {} : { failProjectId: options.failContractProjectId },
  })
  await ctx.plugin(FakeGitlabClient)
  if (options.mountFrontendVerify === true) {
    await ctx.plugin(FakeFrontendVerify, {
      ...options.failFrontendVerifyProjectId === undefined ? {} : { failProjectId: options.failFrontendVerifyProjectId },
    })
  }
  await ctx.plugin(DevOrchestratorService, {
    verifyGitLabAuth: options.verifyGitLabAuth ?? false,
    ...options.maxIdempotentResults === undefined ? {} : { maxIdempotentResults: options.maxIdempotentResults },
    ...options.idempotentStorePath === undefined ? {} : { idempotentStorePath: options.idempotentStorePath },
  })
  const service = ctx.get('devOrchestrator')
  if (!(service instanceof DevOrchestratorService)) throw new Error('test fixture mismatch: devOrchestrator')
  const catalog = FakeProjectCatalog.latest
  if (catalog === undefined) throw new Error('test fixture mismatch: projectCatalog')
  const index = FakeContractIndex.latest
  if (index === undefined) throw new Error('test fixture mismatch: contractIndex')
  const gitlab = FakeGitlabClient.latest
  if (gitlab === undefined) throw new Error('test fixture mismatch: gitlabClient')
  const frontendVerify = options.mountFrontendVerify === true ? FakeFrontendVerify.latest : undefined
  return {
    ctx,
    service,
    catalog,
    index,
    gitlab,
    frontendVerify,
  }
}

function project(id: string, dependsOn: string[]): ResolvedProject {
  return {
    id: brandString<ProjectId>(id),
    label: id.toUpperCase(),
    layer: 'backend',
    gitlabHost: 'gitlab.example.com',
    gitlabPath: `riil/${id}`,
    defaultBranch: 'main',
    localPath: `D:\\repos\\${id}`,
    dependsOn: dependsOn.map(value => brandString<ProjectId>(value)),
    contracts: { kind: 'spring-rest', paths: ['src/**/*.java'] },
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

describe('dev-orchestrator service', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('plans DAG stages with dependency expansion', async () => {
    const { ctx, service } = await mounted()
    const stages = service.plan({ objective: 'Implement user detail page', projects: ['frontend'] })
    expect(stages).toEqual([
      { stage: 0, projects: ['mdc'] },
      { stage: 1, projects: ['appserver'] },
      { stage: 2, projects: ['frontend'] },
    ])
    await ctx.fiber.dispose()
  })

  it('runs checkouts and contract indexing in stage order', async () => {
    const { ctx, service, catalog, index } = await mounted()
    const result = await service.run({ objective: 'Implement user detail page', projects: ['frontend'] })
    expect(result.results.map(item => item.projectId)).toEqual(['mdc', 'appserver', 'frontend'])
    expect(result.results.every(item => item.status === 'done')).toBe(true)
    expect(catalog.ensured).toEqual(['mdc', 'appserver', 'frontend'])
    expect(index.indexed).toEqual(['mdc', 'appserver', 'frontend'])
    await ctx.fiber.dispose()
  })

  it('supports dry-run without checkout/index side effects', async () => {
    const { ctx, service, catalog, index } = await mounted()
    const result = await service.run({ objective: 'Plan only', projects: ['frontend'], dryRun: true })
    expect(result.dryRun).toBe(true)
    expect(catalog.ensured).toEqual([])
    expect(index.indexed).toEqual([])
    await ctx.fiber.dispose()
  })

  it('blocks downstream projects when a dependency fails', async () => {
    const { ctx, service } = await mounted({ failContractProjectId: 'appserver' })
    const result = await service.run({ objective: 'Implement user detail page', projects: ['frontend'] })
    const status = Object.fromEntries(result.results.map(item => [item.projectId, item.status]))
    expect(status).toEqual({ mdc: 'done', appserver: 'failed', frontend: 'blocked' })
    await ctx.fiber.dispose()
  })

  it('optionally verifies gitlab auth before execution', async () => {
    const { ctx, service, gitlab } = await mounted({ verifyGitLabAuth: true })
    await service.run({ objective: 'Implement user detail page', projects: ['frontend'] })
    expect(gitlab.probes).toEqual(['gitlab.example.com:user'])
    await ctx.fiber.dispose()
  })

  it('rejects empty objectives', async () => {
    const { ctx, service } = await mounted()
    expect(() => service.plan({ objective: '   ', projects: ['frontend'] })).toThrow(DevOrchestratorError)
    await ctx.fiber.dispose()
  })

  it('runs frontend verification on configured project with repair and screenshot', async () => {
    const { ctx, service, frontendVerify } = await mounted({ mountFrontendVerify: true })
    const result = await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      frontendVerify: {
        project: 'frontend',
        url: 'http://127.0.0.1:5173/healthz',
        repairCommands: ['pnpm run lint:fix'],
        maxRepairRounds: 1,
        screenshot: {
          command: 'capture ok',
          outputPath: 'artifacts/frontend.png',
        },
      },
    })
    const frontend = result.results.find(item => item.projectId === 'frontend')
    expect(frontend?.status).toBe('done')
    expect(frontend?.frontendVerify).toEqual({
      ready: true,
      roundsUsed: 1,
      screenshotPath: 'artifacts/frontend.png',
    })
    expect(frontendVerify?.repairedSessions.length).toBe(1)
    expect(frontendVerify?.screenshotSessions.length).toBe(1)
    expect(frontendVerify?.stoppedSessions.length).toBe(1)
    await ctx.fiber.dispose()
  })

  it('fails and blocks downstream when frontend verification fails', async () => {
    const { ctx, service } = await mounted({ mountFrontendVerify: true, failFrontendVerifyProjectId: 'appserver' })
    const result = await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      frontendVerify: {
        project: 'appserver',
        url: 'http://127.0.0.1:8080/healthz',
      },
    })
    const status = Object.fromEntries(result.results.map(item => [item.projectId, item.status]))
    expect(status).toEqual({ mdc: 'done', appserver: 'failed', frontend: 'blocked' })
    await ctx.fiber.dispose()
  })

  it('fails fast when frontend verification is requested without mounted service', async () => {
    const { ctx, service } = await mounted()
    const result = await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      frontendVerify: {
        project: 'frontend',
        url: 'http://127.0.0.1:5173/healthz',
      },
    })
    const frontend = result.results.find(item => item.projectId === 'frontend')
    expect(frontend?.status).toBe('failed')
    expect(frontend?.message).toContain('frontendVerify service is not mounted')
    await ctx.fiber.dispose()
  })

  it('rejects run when approval is required but not granted', async () => {
    const { ctx, service } = await mounted()
    await expect(service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: {
        approvalRequired: true,
        approvalGranted: false,
      },
    })).rejects.toThrow('policy requires explicit approval before execution')
    await ctx.fiber.dispose()
  })

  it('rejects run when selected projects are outside allowProjects', async () => {
    const { ctx, service } = await mounted()
    await expect(service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: {
        allowProjects: ['frontend'],
      },
    })).rejects.toThrow('policy allowProjects denies selected projects: appserver, mdc')
    await ctx.fiber.dispose()
  })

  it('replays completed result when policy idempotencyKey is reused', async () => {
    const { ctx, service, catalog, index } = await mounted()
    const first = await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: { idempotencyKey: 'job-123' },
    })
    const second = await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: { idempotencyKey: 'job-123' },
    })
    expect(second).toEqual(first)
    expect(catalog.ensured).toEqual(['mdc', 'appserver', 'frontend'])
    expect(index.indexed).toEqual(['mdc', 'appserver', 'frontend'])
    await ctx.fiber.dispose()
  })

  it('replays persisted idempotent result across service instances', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-dev-orchestrator-'))
    const storePath = join(root, 'idempotent-results.json')
    try {
      const firstRun = await mounted({ idempotentStorePath: storePath })
      await firstRun.service.run({
        objective: 'Implement user detail page',
        projects: ['frontend'],
        policy: { idempotencyKey: 'job-persisted' },
      })
      expect(firstRun.catalog.ensured).toEqual(['mdc', 'appserver', 'frontend'])
      await firstRun.ctx.fiber.dispose()

      const secondRun = await mounted({ idempotentStorePath: storePath })
      await secondRun.service.run({
        objective: 'Implement user detail page',
        projects: ['frontend'],
        policy: { idempotencyKey: 'job-persisted' },
      })
      expect(secondRun.catalog.ensured).toEqual([])
      await secondRun.ctx.fiber.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('fails loud when persisted idempotent store JSON is malformed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-dev-orchestrator-'))
    const storePath = join(root, 'idempotent-results.json')
    try {
      await writeFile(storePath, '{invalid', 'utf8')
      const { ctx, service } = await mounted({ idempotentStorePath: storePath })
      await expect(service.run({ objective: 'Implement user detail page', projects: ['frontend'] }))
        .rejects.toThrow('failed to parse idempotent result store')
      await ctx.fiber.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('evicts old idempotent results when cache limit is reached', async () => {
    const { ctx, service, catalog } = await mounted({ maxIdempotentResults: 1 })
    await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: { idempotencyKey: 'job-a' },
    })
    await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: { idempotencyKey: 'job-b' },
    })
    await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: { idempotencyKey: 'job-a' },
    })
    expect(catalog.ensured).toEqual([
      'mdc', 'appserver', 'frontend',
      'mdc', 'appserver', 'frontend',
      'mdc', 'appserver', 'frontend',
    ])
    await ctx.fiber.dispose()
  })

  it('rejects concurrent run when policy idempotencyKey is already in flight', async () => {
    const { ctx, service } = await mounted({ checkoutDelayMs: 40 })
    const first = service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: { idempotencyKey: 'job-xyz' },
    })
    await expect(service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: { idempotencyKey: 'job-xyz' },
    })).rejects.toThrow('policy idempotencyKey "job-xyz" is already running')
    await first
    await ctx.fiber.dispose()
  })

  it('marks remaining projects failed or blocked when policy maxRunMs budget is exhausted during execution', async () => {
    const { ctx, service } = await mounted({ checkoutDelayMs: 40 })
    const result = await service.run({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      policy: { maxRunMs: 10 },
    })
    const status = Object.fromEntries(result.results.map(item => [item.projectId, item.status]))
    expect(status).toEqual({ mdc: 'failed', appserver: 'blocked', frontend: 'blocked' })
    expect(result.results[0]?.message).toContain('policy maxRunMs budget exhausted during checkout for project "mdc"')
    await ctx.fiber.dispose()
  })
})

