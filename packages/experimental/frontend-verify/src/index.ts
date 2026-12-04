/**
 * Frontend verification runtime: dev server lifecycle and readiness probing.
 * @module @deepseek-ai/dsh-frontend-verify
 */

import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-project-catalog/src/index.ts'
import type {} from '@deepseek-ai/dsh-shell/src/index.ts'
import { CatalogError } from '@deepseek-ai/dsh-project-catalog/src/errors.ts'
import type { ProjectCatalogService, ResolvedProject } from '@deepseek-ai/dsh-project-catalog'
import { FrontendVerifyError } from './errors.ts'
import type {
  FrontendVerifyAutoRepairRequest,
  FrontendVerifyAutoRepairResult,
  FrontendVerifyCaptureScreenshotRequest,
  FrontendVerifyCaptureScreenshotResult,
  FrontendVerifyProbeRequest,
  FrontendVerifyRepairRoundResult,
  FrontendVerifyProbeResult,
  FrontendVerifyServer,
  FrontendVerifyStartRequest,
  FrontendVerifyStopResult,
} from './types.ts'
import type { ShellExecution, ShellExecutor } from '@deepseek-ai/dsh-shell'

export { FrontendVerifyError, type FrontendVerifyErrorCode } from './errors.ts'
export type {
  FrontendVerifyAutoRepairRequest,
  FrontendVerifyAutoRepairResult,
  FrontendVerifyCaptureScreenshotRequest,
  FrontendVerifyCaptureScreenshotResult,
  FrontendVerifyProbeRequest,
  FrontendVerifyRepairRoundResult,
  FrontendVerifyProbeResult,
  FrontendVerifyServer,
  FrontendVerifyStartRequest,
  FrontendVerifyStopResult,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    frontendVerify: FrontendVerifyService
  }
}

/** Cordis plugin name. */
export const name = 'frontend-verify'
/** Required services. */
export const inject = ['projectCatalog', 'shell']

/** Runtime configuration for server probing and output retention. */
export interface Config {
  /** Default timeout for one readiness probe run. */
  defaultProbeTimeoutMs?: number
  /** Default interval between readiness probe attempts. */
  defaultProbeIntervalMs?: number
  /** Maximum retained tail length from process incremental output. */
  maxRetainedOutputChars?: number
  /** Default timeout for one screenshot capture command run. */
  screenshotTimeoutMs?: number
  /** Default upper bound of automatic repair rounds in verifyWithRepair(). */
  defaultMaxRepairRounds?: number
  /** Default timeout for one automatic repair command run. */
  repairCommandTimeoutMs?: number
}

/** Loader schema with defaults and generated configuration docs. */
export const Config: z<Config> = z.object({
  defaultProbeTimeoutMs: z.number().step(1).min(1000).default(60_000),
  defaultProbeIntervalMs: z.number().step(1).min(100).default(1_000),
  maxRetainedOutputChars: z.number().step(1).min(1024).default(32_768),
  screenshotTimeoutMs: z.number().step(1).min(1000).default(120_000),
  defaultMaxRepairRounds: z.number().step(1).min(0).max(20).default(2),
  repairCommandTimeoutMs: z.number().step(1).min(1000).default(60_000),
})

interface RunningServer {
  readonly server: FrontendVerifyServer
  readonly process: ShellExecution
  outputTail: string
}

/** Owns frontend dev-server sessions and readiness checks. */
export class FrontendVerifyService extends Service {
  static inject = ['projectCatalog', 'shell']
  static Config = Config

  private readonly config: Required<Config>
  private readonly sessions = new Map<string, RunningServer>()
  private nextId = 1

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'frontendVerify')
    this.config = {
      defaultProbeTimeoutMs: config.defaultProbeTimeoutMs ?? 60_000,
      defaultProbeIntervalMs: config.defaultProbeIntervalMs ?? 1_000,
      maxRetainedOutputChars: config.maxRetainedOutputChars ?? 32_768,
      screenshotTimeoutMs: config.screenshotTimeoutMs ?? 120_000,
      defaultMaxRepairRounds: config.defaultMaxRepairRounds ?? 2,
      repairCommandTimeoutMs: config.repairCommandTimeoutMs ?? 60_000,
    }
    ctx.effect(() => async () => {
      await Promise.allSettled([...this.sessions.keys()].map(id => this.stop(id)))
    }, 'frontend-verify: stop all servers')
  }

  /**
   * Start one frontend dev server process and remember its handle.
   * @param request - project reference, command/workdir overrides, and probe URL.
   * @param signal - optional cancellation while process is starting.
   * @returns created server session facts.
   */
  async start(request: FrontendVerifyStartRequest, signal?: AbortSignal): Promise<FrontendVerifyServer> {
    const project = this.resolveProject(request.project)
    const command = requiredString(request.command ?? project.dev?.serve, 'command')
    const workdir = request.workdir === undefined ? project.localPath : requiredString(request.workdir, 'workdir')
    const url = requiredString(request.url, 'url')
    const id = `fv-${String(this.nextId)}`
    this.nextId += 1
    const shell: ShellExecutor = this.ctx.shell
    try {
      const spec = shell.resolve({ command, workdir, onExpiry: 'none', ...signal === undefined ? {} : { signal } })
      const process = await shell.execute(spec)
      const server: FrontendVerifyServer = {
        id,
        projectId: project.id,
        command,
        workdir,
        url,
        startedAt: new Date().toISOString(),
      }
      this.sessions.set(id, { server, process, outputTail: '' })
      return server
    } catch (error) {
      throw new FrontendVerifyError(
        `failed to start frontend server for project "${project.id}": ${messageOf(error)}`,
        'FRONTEND_VERIFY_START_FAILED',
        { cause: error as Error },
      )
    }
  }

  /**
   * Probe one running server session until ready, timeout, or process exit.
   * @param request - server id and optional timeout/interval overrides.
   * @param signal - optional cancellation.
   * @returns readiness outcome with bounded recent process output.
   */
  async probe(request: FrontendVerifyProbeRequest, signal?: AbortSignal): Promise<FrontendVerifyProbeResult> {
    const session = this.requireSession(request.id)
    const timeoutMs = request.timeoutMs ?? this.config.defaultProbeTimeoutMs
    const intervalMs = request.intervalMs ?? this.config.defaultProbeIntervalMs
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new FrontendVerifyError('timeoutMs must be a positive integer', 'FRONTEND_VERIFY_INVALID')
    }
    if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
      throw new FrontendVerifyError('intervalMs must be a positive integer', 'FRONTEND_VERIFY_INVALID')
    }
    const started = Date.now()
    let attempts = 0
    let hadRequestFailure = false
    while (Date.now() - started <= timeoutMs) {
      if (signal?.aborted === true) throw signal.reason
      this.pullOutput(session)
      attempts += 1
      try {
        const response = await fetch(session.server.url, {
          method: 'GET',
          redirect: 'manual',
          ...signal === undefined ? {} : { signal },
        })
        if (response.status >= 200 && response.status < 400) {
          const consolePattern = compileOptionalRegex(request.consoleErrorPattern, 'consoleErrorPattern')
          if (consolePattern !== undefined && consolePattern.test(session.outputTail)) {
            return {
              id: session.server.id,
              url: session.server.url,
              ready: false,
              attempts,
              elapsedMs: Date.now() - started,
              statusCode: response.status,
              reason: 'console-assertion-failed',
              recentOutput: session.outputTail,
            }
          }
          const networkPattern = compileOptionalRegex(request.networkErrorPattern, 'networkErrorPattern')
          if (networkPattern !== undefined && networkPattern.test(session.outputTail)) {
            return {
              id: session.server.id,
              url: session.server.url,
              ready: false,
              attempts,
              elapsedMs: Date.now() - started,
              statusCode: response.status,
              reason: 'network-assertion-failed',
              recentOutput: session.outputTail,
            }
          }
          return {
            id: session.server.id,
            url: session.server.url,
            ready: true,
            attempts,
            elapsedMs: Date.now() - started,
            statusCode: response.status,
            recentOutput: session.outputTail,
          }
        }
      } catch (error) {
        hadRequestFailure = true
        void error
      }
      if (session.process.status !== 'running') {
        return {
          id: session.server.id,
          url: session.server.url,
          ready: false,
          attempts,
          elapsedMs: Date.now() - started,
          reason: 'process-exited',
          recentOutput: session.outputTail,
        }
      }
      await sleep(intervalMs, signal)
    }
    this.pullOutput(session)
    return {
      id: session.server.id,
      url: session.server.url,
      ready: false,
      attempts,
      elapsedMs: Date.now() - started,
      reason: hadRequestFailure ? 'request-failed' : 'timeout',
      recentOutput: session.outputTail,
    }
  }

  /**
   * Probe with bounded automatic repair rounds and explicit failure attribution.
   * @param request - probe parameters plus repair commands and budget.
   * @param signal - optional cancellation.
   * @returns final readiness and per-round repair outcomes.
   */
  async verifyWithRepair(
    request: FrontendVerifyAutoRepairRequest,
    signal?: AbortSignal,
  ): Promise<FrontendVerifyAutoRepairResult> {
    const session = this.requireSession(request.id)
    if (!Array.isArray(request.repairCommands) || request.repairCommands.length === 0) {
      throw new FrontendVerifyError('repairCommands must contain at least one command', 'FRONTEND_VERIFY_INVALID')
    }
    const repairCommands = request.repairCommands.map((command, index) => requiredString(command, `repairCommands[${String(index)}]`))
    const maxRepairRounds = request.maxRepairRounds ?? this.config.defaultMaxRepairRounds
    if (!Number.isSafeInteger(maxRepairRounds) || maxRepairRounds < 0) {
      throw new FrontendVerifyError('maxRepairRounds must be a non-negative integer', 'FRONTEND_VERIFY_INVALID')
    }
    const repairTimeoutMs = request.repairTimeoutMs ?? this.config.repairCommandTimeoutMs
    if (!Number.isSafeInteger(repairTimeoutMs) || repairTimeoutMs <= 0) {
      throw new FrontendVerifyError('repairTimeoutMs must be a positive integer', 'FRONTEND_VERIFY_INVALID')
    }
    const probeRequest: FrontendVerifyProbeRequest = {
      id: request.id,
      ...request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs },
      ...request.intervalMs === undefined ? {} : { intervalMs: request.intervalMs },
      ...request.consoleErrorPattern === undefined ? {} : { consoleErrorPattern: request.consoleErrorPattern },
      ...request.networkErrorPattern === undefined ? {} : { networkErrorPattern: request.networkErrorPattern },
    }
    let lastProbe = await this.probe(probeRequest, signal)
    if (lastProbe.ready) {
      return {
        id: session.server.id,
        url: session.server.url,
        ready: true,
        roundsUsed: 0,
        maxRepairRounds,
        finalReason: 'probe-ready',
        lastProbe,
        rounds: [],
        recentOutput: lastProbe.recentOutput,
      }
    }
    const rounds: FrontendVerifyRepairRoundResult[] = []
    for (let round = 1; round <= maxRepairRounds; round += 1) {
      if (signal?.aborted === true) throw signal.reason
      const command = repairCommands[(round - 1) % repairCommands.length] as string
      const repair = await this.runRepairCommand(session, round, command, repairTimeoutMs, signal)
      if (repair.exitCode !== 0 || repair.signal !== null) {
        const failedRound: FrontendVerifyRepairRoundResult = { ...repair, reason: 'repair-command-failed' }
        rounds.push(failedRound)
        this.pullOutput(session)
        return {
          id: session.server.id,
          url: session.server.url,
          ready: false,
          roundsUsed: round,
          maxRepairRounds,
          finalReason: 'repair-command-failed',
          lastProbe,
          rounds,
          recentOutput: session.outputTail,
        }
      }
      lastProbe = await this.probe(probeRequest, signal)
      if (lastProbe.ready) {
        rounds.push(repair)
        return {
          id: session.server.id,
          url: session.server.url,
          ready: true,
          roundsUsed: round,
          maxRepairRounds,
          finalReason: 'probe-ready',
          lastProbe,
          rounds,
          recentOutput: lastProbe.recentOutput,
        }
      }
      rounds.push({ ...repair, reason: 'probe-not-ready' })
    }
    this.pullOutput(session)
    return {
      id: session.server.id,
      url: session.server.url,
      ready: false,
      roundsUsed: maxRepairRounds,
      maxRepairRounds,
      finalReason: 'repair-budget-exhausted',
      lastProbe,
      rounds,
      recentOutput: session.outputTail,
    }
  }

  /**
   * Run one screenshot command for a running server session and return the produced artifact path.
   * @param request - server id, screenshot command, and output file path.
   * @param signal - optional cancellation.
   * @returns screenshot artifact facts and bounded recent output.
   */
  async captureScreenshot(
    request: FrontendVerifyCaptureScreenshotRequest,
    signal?: AbortSignal,
  ): Promise<FrontendVerifyCaptureScreenshotResult> {
    const session = this.requireSession(request.id)
    const command = requiredString(request.command, 'command')
    const outputPath = requiredString(request.outputPath, 'outputPath')
    const timeoutMs = request.timeoutMs ?? this.config.screenshotTimeoutMs
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
      throw new FrontendVerifyError('timeoutMs must be a positive integer', 'FRONTEND_VERIFY_INVALID')
    }
    const absoluteOutputPath = isAbsolute(outputPath) ? outputPath : resolve(session.server.workdir, outputPath)
    const shell: ShellExecutor = this.ctx.shell
    const spec = shell.resolve({
      command,
      workdir: session.server.workdir,
      timeoutMs,
      ...signal === undefined ? {} : { signal },
    })
    const result = await (await shell.execute(spec)).result()
    this.pullOutput(session)
    if (result.exitCode !== 0 || result.signal !== null) {
      const detail = `${result.stderr.text}\n${result.stdout.text}`.trim()
      throw new FrontendVerifyError(
        `screenshot capture command failed for session "${session.server.id}" with exit ${String(result.exitCode)}`
        + `${detail.length === 0 ? '' : `: ${detail}`}`,
        'FRONTEND_VERIFY_CAPTURE_FAILED',
      )
    }
    if (!existsSync(absoluteOutputPath)) {
      throw new FrontendVerifyError(
        `screenshot file was not created at "${absoluteOutputPath}"`,
        'FRONTEND_VERIFY_CAPTURE_FAILED',
      )
    }
    return {
      id: session.server.id,
      outputPath: absoluteOutputPath,
      exitCode: result.exitCode,
      signal: result.signal,
      recentOutput: session.outputTail,
    }
  }

  /**
   * Stop one running server session and forget it.
   * @param id - server id returned by start().
   * @returns stop outcome with final incremental output.
   */
  async stop(id: string): Promise<FrontendVerifyStopResult> {
    const session = this.requireSession(id)
    if (session.process.status === 'running') session.process.kill()
    await session.process.done
    this.pullOutput(session)
    this.sessions.delete(id)
    return {
      id,
      stopped: true,
      exitCode: session.process.exitCode,
      signal: session.process.signal,
      recentOutput: session.outputTail,
    }
  }

  private resolveProject(reference: string): ResolvedProject {
    const trimmed = requiredString(reference, 'project')
    const catalog: ProjectCatalogService = this.ctx.projectCatalog
    try {
      return catalog.get(trimmed)
    } catch (error) {
      if (!(error instanceof CatalogError) || error.code !== 'PROJECT_NOT_FOUND') throw error
    }
    const resolved = catalog.resolve(trimmed)
    if (resolved === undefined) {
      throw new FrontendVerifyError(`no declared project matches "${trimmed}"`, 'FRONTEND_VERIFY_INVALID')
    }
    return resolved
  }

  private requireSession(id: string): RunningServer {
    const trimmed = requiredString(id, 'id')
    const session = this.sessions.get(trimmed)
    if (session === undefined) {
      throw new FrontendVerifyError(`frontend verify session "${trimmed}" was not found`, 'FRONTEND_VERIFY_NOT_FOUND')
    }
    return session
  }

  private pullOutput(session: RunningServer): void {
    const next = session.process.readOutput()
    if (next.delta.length === 0) return
    session.outputTail = tail(session.outputTail + next.delta, this.config.maxRetainedOutputChars)
  }

  private async runRepairCommand(
    session: RunningServer,
    round: number,
    command: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<FrontendVerifyRepairRoundResult> {
    const shell: ShellExecutor = this.ctx.shell
    const spec = shell.resolve({
      command,
      workdir: session.server.workdir,
      timeoutMs,
      ...signal === undefined ? {} : { signal },
    })
    const execution = await shell.execute(spec)
    const result = await execution.result()
    this.pullOutput(session)
    return {
      round,
      command,
      exitCode: result.exitCode,
      signal: result.signal,
    }
  }
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new FrontendVerifyError(`${name} must be a string`, 'FRONTEND_VERIFY_INVALID')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new FrontendVerifyError(`${name} must not be empty`, 'FRONTEND_VERIFY_INVALID')
  return trimmed
}

function tail(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(text.length - maxChars)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function compileOptionalRegex(pattern: string | undefined, fieldName: string): RegExp | undefined {
  if (pattern === undefined) return undefined
  const text = requiredString(pattern, fieldName)
  try {
    return new RegExp(text, 'm')
  } catch (error) {
    throw new FrontendVerifyError(
      `${fieldName} must be a valid regular expression: ${messageOf(error)}`,
      'FRONTEND_VERIFY_INVALID',
      { cause: error as Error },
    )
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const abortSignal = signal
  if (abortSignal?.aborted === true) return Promise.reject(abortSignal.reason)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      abortSignal?.removeEventListener('abort', onAbort)
      reject(abortSignal?.reason)
    }
    abortSignal?.addEventListener('abort', onAbort, { once: true })
  })
}

export default FrontendVerifyService

