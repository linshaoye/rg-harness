import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { CatalogError } from '@deepseek-ai/dsh-project-catalog/src/errors.ts'
import { ShellExecutor } from '@deepseek-ai/dsh-shell/src/index.ts'
import type { ProjectId, ResolvedProject } from '@deepseek-ai/dsh-project-catalog/src/types.ts'
import type { ShellExecRequest, ShellExecSpec, ShellExecution, ShellRunResult } from '@deepseek-ai/dsh-shell/src/types.ts'
import FrontendVerifyService, { FrontendVerifyError } from '../src/index.ts'

class FakeProjectCatalog extends Service {
  constructor(ctx: Context, private readonly projects: ResolvedProject[]) {
    super(ctx, 'projectCatalog')
  }

  get(id: string): ResolvedProject {
    const project = this.projects.find(item => item.id === id)
    if (project === undefined) throw new CatalogError(`unknown project ${id}`, 'PROJECT_NOT_FOUND')
    return project
  }

  resolve(text: string): ResolvedProject | undefined {
    const needle = text.trim().toLowerCase()
    return this.projects.find(project => project.label.toLowerCase() === needle || project.gitlabPath.toLowerCase().includes(needle))
  }
}

class FakeExecution implements ShellExecution {
  status: 'running' | 'completed' | 'killed' = 'running'
  exitCode: number | null = null
  signal: NodeJS.Signals | null = null
  readonly observed = {
    stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
    stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
  }
  private readonly outputQueue: string[]
  private readonly stdoutText: string
  private readonly stderrText: string
  private doneResolve!: () => void
  readonly done = new Promise<void>((resolve) => {
    this.doneResolve = resolve
  })

  constructor(options: { outputQueue?: string[]; stdoutText?: string; stderrText?: string } = {}) {
    this.outputQueue = options.outputQueue ?? []
    this.stdoutText = options.stdoutText ?? ''
    this.stderrText = options.stderrText ?? ''
  }

  readOutput(): { delta: string; lossy: boolean } {
    const delta = this.outputQueue.shift() ?? ''
    return { delta, lossy: false }
  }

  kill(): boolean {
    if (this.status !== 'running') return false
    this.status = 'killed'
    this.signal = 'SIGTERM'
    this.doneResolve()
    return true
  }

  complete(exitCode = 0): void {
    this.status = 'completed'
    this.exitCode = exitCode
    this.doneResolve()
  }

  async result(): Promise<ShellRunResult> {
    await this.done
    return {
      exitCode: this.exitCode,
      signal: this.signal,
      timedOut: false,
      aborted: false,
      timeoutMs: 60_000,
      stdout: { text: this.stdoutText, truncated: false },
      stderr: { text: this.stderrText, truncated: false },
    }
  }
}

class FakeShell extends ShellExecutor {
  readonly started: ShellExecSpec[] = []
  readonly executions: FakeExecution[] = []

  resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command,
      workdir: request.workdir ?? 'D:\\repos',
      timeoutMs: request.timeoutMs ?? 60_000,
      onExpiry: request.onExpiry ?? 'kill',
      stdoutMaxBytes: request.stdoutMaxBytes ?? 4096,
      ...request.signal === undefined ? {} : { signal: request.signal },
      ...request.stdin === undefined ? {} : { stdin: request.stdin },
      ...request.env === undefined ? {} : { env: request.env },
      ...request.dshEnv === undefined ? {} : { dshEnv: request.dshEnv },
      sandboxPolicy: request.sandboxPolicy,
    }
  }

  async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    this.started.push(spec)
    let execution: FakeExecution
    if (spec.onExpiry === 'none') {
      execution = new FakeExecution({ outputQueue: ['booting...\n'] })
    } else if (spec.command.includes('fail-capture') || spec.command.includes('fail-repair')) {
      execution = new FakeExecution({ stdoutText: '', stderrText: 'capture failed' })
    } else {
      execution = new FakeExecution({ stdoutText: 'captured', stderrText: '' })
    }
    if (spec.onExpiry !== 'none') execution.complete((spec.command.includes('fail-capture') || spec.command.includes('fail-repair')) ? 2 : 0)
    this.executions.push(execution)
    return execution
  }
}

function project(id: string, serve: string): ResolvedProject {
  return {
    id: brandString<ProjectId>(id),
    label: id.toUpperCase(),
    layer: 'frontend',
    gitlabHost: 'gitlab.example.com',
    gitlabPath: `riil/${id}`,
    defaultBranch: 'main',
    localPath: `D:\\repos\\${id}`,
    dependsOn: [],
    contracts: { kind: 'openapi-client', paths: ['src/api/**/*.ts'] },
    dev: { serve },
  }
}

async function mounted() {
  const ctx = new Context()
  await ctx.plugin(FakeProjectCatalog, [project('frontend', 'pnpm dev')])
  await ctx.plugin(FakeShell)
  await ctx.plugin(FrontendVerifyService, { defaultProbeTimeoutMs: 1000, defaultProbeIntervalMs: 100 })
  return { ctx, service: ctx.frontendVerify, shell: ctx.shell as FakeShell }
}

describe('frontend-verify service', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('starts a server from project dev command', async () => {
    const { ctx, service, shell } = await mounted()
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    expect(started.projectId).toBe('frontend')
    expect(shell.started[0]?.command).toBe('pnpm dev')
    expect(shell.started[0]?.onExpiry).toBe('none')
    await ctx.fiber.dispose()
  })

  it('probes until the target is ready', async () => {
    const { ctx, service } = await mounted()
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1
      return new Response('', { status: calls >= 2 ? 200 : 503 })
    }))
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    const result = await service.probe({ id: started.id, timeoutMs: 120, intervalMs: 5 })
    expect(result.ready).toBe(true)
    expect(result.statusCode).toBe(200)
    expect(result.attempts).toBeGreaterThanOrEqual(2)
    expect(result.recentOutput).toContain('booting')
    await ctx.fiber.dispose()
  })

  it('reports request-failed when probe times out with network errors', async () => {
    const { ctx, service } = await mounted()
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('connect refused')
    }))
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    const result = await service.probe({ id: started.id, timeoutMs: 40, intervalMs: 5 })
    expect(result.ready).toBe(false)
    expect(result.reason).toBe('request-failed')
    await ctx.fiber.dispose()
  })

  it('fails probe when console assertion pattern matches recent output', async () => {
    const { ctx, service, shell } = await mounted()
    vi.spyOn(shell, 'execute').mockImplementationOnce(async (spec) => {
      const execution = new FakeExecution({ outputQueue: ['Unhandled TypeError: x is not a function\n'] })
      shell.started.push(spec)
      shell.executions.push(execution)
      return execution
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    const result = await service.probe({ id: started.id, timeoutMs: 120, intervalMs: 5, consoleErrorPattern: 'TypeError' })
    expect(result.ready).toBe(false)
    expect(result.reason).toBe('console-assertion-failed')
    await ctx.fiber.dispose()
  })

  it('captures screenshot through a shell command and returns artifact path', async () => {
    const { ctx, service } = await mounted()
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    const dir = await mkdtemp(join(tmpdir(), 'frontend-verify-'))
    const shot = join(dir, 'page.png')
    await writeFile(shot, 'png')
    const result = await service.captureScreenshot({ id: started.id, command: 'capture ok', outputPath: shot })
    expect(result.outputPath).toBe(shot)
    expect(result.exitCode).toBe(0)
    await ctx.fiber.dispose()
  })

  it('verifies with bounded repair rounds until probe is ready', async () => {
    const { ctx, service, shell } = await mounted()
    let repaired = false
    vi.spyOn(shell, 'execute').mockImplementation(async (spec) => {
      shell.started.push(spec)
      if (spec.onExpiry === 'none') {
        const started = new FakeExecution({ outputQueue: ['booting...\n'] })
        shell.executions.push(started)
        return started
      }
      if (spec.command === 'repair ok') repaired = true
      const execution = new FakeExecution({ stdoutText: 'repair-done', stderrText: '' })
      execution.complete(0)
      shell.executions.push(execution)
      return execution
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: repaired ? 200 : 503 })))
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    const result = await service.verifyWithRepair({
      id: started.id,
      timeoutMs: 20,
      intervalMs: 5,
      repairCommands: ['repair ok'],
      maxRepairRounds: 2,
    })
    expect(result.ready).toBe(true)
    expect(result.roundsUsed).toBe(1)
    expect(result.finalReason).toBe('probe-ready')
    expect(result.rounds).toEqual([{ round: 1, command: 'repair ok', exitCode: 0, signal: null }])
    await ctx.fiber.dispose()
  })

  it('returns repair-command-failed when repair command exits nonzero', async () => {
    const { ctx, service } = await mounted()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    const result = await service.verifyWithRepair({
      id: started.id,
      timeoutMs: 20,
      intervalMs: 5,
      repairCommands: ['repair fail-repair'],
      maxRepairRounds: 2,
    })
    expect(result.ready).toBe(false)
    expect(result.finalReason).toBe('repair-command-failed')
    expect(result.rounds[0]?.reason).toBe('repair-command-failed')
    await ctx.fiber.dispose()
  })

  it('returns repair-budget-exhausted when rounds are used up', async () => {
    const { ctx, service } = await mounted()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    const result = await service.verifyWithRepair({
      id: started.id,
      timeoutMs: 20,
      intervalMs: 5,
      repairCommands: ['repair ok'],
      maxRepairRounds: 1,
    })
    expect(result.ready).toBe(false)
    expect(result.finalReason).toBe('repair-budget-exhausted')
    expect(result.rounds).toEqual([{ round: 1, command: 'repair ok', exitCode: 0, signal: null, reason: 'probe-not-ready' }])
    await ctx.fiber.dispose()
  })

  it('stops and forgets the running session', async () => {
    const { ctx, service, shell } = await mounted()
    const started = await service.start({ project: 'frontend', url: 'http://127.0.0.1:5173/healthz' })
    const stopped = await service.stop(started.id)
    expect(stopped.stopped).toBe(true)
    expect(shell.executions[0]?.status).toBe('killed')
    await expect(service.stop(started.id)).rejects.toMatchObject({
      code: 'FRONTEND_VERIFY_NOT_FOUND',
    } satisfies Partial<FrontendVerifyError>)
    await ctx.fiber.dispose()
  })
})

