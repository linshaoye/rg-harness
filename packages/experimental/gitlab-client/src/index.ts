/**
 * GitLab PAT client service: authenticated REST and clone/fetch over subprocess git.
 * @module @deepseek-ai/dsh-gitlab-client
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { GitLabClientError } from './errors.ts'
import type { GitCloneRequest, GitFetchRequest, GitLabRestRequest, JsonValue } from './types.ts'
import type { SubprocessHandle, SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'

export type { GitLabClientErrorCode } from './errors.ts'
export { GitLabClientError }
export type { GitCloneRequest, GitFetchRequest, GitLabRestRequest, JsonValue } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    gitlabClient: GitLabClientService
  }
}

/** Cordis plugin name. */
export const name = 'gitlab-client'
/** Required capability services. */
export const inject = ['subprocess', 'credentials']

/** Configuration of REST and git subprocess limits. */
export interface Config {
  /** Credential reference (environment-variable name) holding the GitLab PAT. */
  gitlabTokenEnv?: string
  /** Git executable name or path used by clone/fetch helpers. */
  gitCommand?: string
  /** Deadline in milliseconds for one REST or git operation. */
  timeoutMs?: number
  /** Subprocess termination grace in milliseconds. */
  graceMs?: number
  /** Maximum captured bytes per git subprocess output stream. */
  maxOutputBytes?: number
  /** Maximum UTF-8 bytes accepted from one REST response body. */
  maxResponseBytes?: number
}

interface ResolvedConfig {
  gitlabTokenEnv: string
  gitCommand: string
  timeoutMs: number
  graceMs: number
  maxOutputBytes: number
  maxResponseBytes: number
}

/** Loader schema with defaults and generated configuration docs. */
export const Config: z<Config> = z.object({
  gitlabTokenEnv: z.string().role('credential-ref').default('GITLAB_TOKEN'),
  gitCommand: z.string().min(1).default('git'),
  timeoutMs: z.number().step(1).default(60_000),
  graceMs: z.number().step(1).default(3_000),
  maxOutputBytes: z.number().step(1).default(65_536),
  maxResponseBytes: z.number().step(1).default(1_048_576),
})

/** Authenticated GitLab REST and git clone/fetch helper service. */
export class GitLabClientService extends Service {
  static inject = ['subprocess', 'credentials']

  static Config = Config

  private readonly config: ResolvedConfig

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'gitlabClient')
    this.config = resolveConfig(config)
  }

  /**
   * Run one GitLab REST request with PAT authentication.
   * @param request - host, path, method, and optional JSON body.
   * @param signal - optional cancellation.
   * @returns parsed JSON response.
   */
  async rest<T extends JsonValue = JsonValue>(request: GitLabRestRequest, signal?: AbortSignal): Promise<T> {
    const token = await this.requireToken()
    const method = request.method ?? 'GET'
    const url = restUrl(request.host, request.path)
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'PRIVATE-TOKEN': token,
      ...request.body === undefined ? {} : { 'Content-Type': 'application/json' },
      ...request.headers ?? {},
    }
    if ('PRIVATE-TOKEN' in (request.headers ?? {})) {
      throw new GitLabClientError('gitlab-client headers must not set PRIVATE-TOKEN; configure the credential reference instead', 'GITLAB_CLIENT_INVALID')
    }
    const timeout = AbortSignal.timeout(this.config.timeoutMs)
    const merged = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let response: Response
    try {
      response = await fetch(url, {
        method,
        headers,
        ...request.body === undefined ? {} : { body: JSON.stringify(request.body) },
        signal: merged,
      })
    } catch (error) {
      if (merged.aborted) throw merged.reason
      throw new GitLabClientError(
        `gitlab REST request failed for ${method} ${url}: ${messageOf(error)}`,
        'GITLAB_REST_FAILED',
        { cause: error },
      )
    }
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > this.config.maxResponseBytes) {
      throw new GitLabClientError(
        `gitlab REST response exceeds maxResponseBytes for ${method} ${url}`,
        'GITLAB_REST_TOO_LARGE',
      )
    }
    const scrubbed = scrub(text, token)
    if (!response.ok) {
      throw new GitLabClientError(
        `gitlab REST ${method} ${url} failed with status ${response.status}: ${preview(scrubbed)}`,
        'GITLAB_REST_FAILED',
      )
    }
    try {
      return JSON.parse(text) as T
    } catch (error) {
      throw new GitLabClientError(
        `gitlab REST ${method} ${url} returned non-JSON content`,
        'GITLAB_REST_FAILED',
        { cause: error },
      )
    }
  }

  /**
   * Run authenticated `git clone`.
   * @param request - clone target and optional branch.
   * @param signal - optional cancellation.
   */
  async clone(request: GitCloneRequest, signal?: AbortSignal): Promise<void> {
    const args = ['clone', ...request.branch === undefined ? [] : ['--branch', request.branch], request.remoteUrl, request.targetPath]
    await this.runGit(request.cwd, args, request.remoteUrl, signal)
  }

  /**
   * Run authenticated `git fetch --prune`.
   * @param request - checkout path and optional remote name.
   * @param signal - optional cancellation.
   */
  async fetch(request: GitFetchRequest, signal?: AbortSignal): Promise<void> {
    await this.runGit(request.cwd, ['fetch', '--prune', request.remote ?? 'origin'], undefined, signal)
  }

  private async runGit(cwd: string, args: string[], remoteUrl: string | undefined, signal?: AbortSignal): Promise<void> {
    const token = await this.requireToken()
    const executable = await this.ctx.subprocess.resolveExecutable(this.config.gitCommand)
    const auth = remoteUrl === undefined || !/^https?:\/\//i.test(remoteUrl)
      ? []
      : ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString('base64')}`]
    const argv = [executable, ...auth, ...args]
    const timeout = AbortSignal.timeout(this.config.timeoutMs)
    const merged = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let handle: SubprocessHandle
    try {
      handle = this.ctx.subprocess.spawn({
        argv,
        cwd,
        signal: merged,
        graceMs: this.config.graceMs,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: this.config.maxOutputBytes },
          stderr: { maxBytes: this.config.maxOutputBytes },
        },
      })
    } catch (error) {
      throw new GitLabClientError(
        `git ${args[0] ?? ''} failed to run in ${cwd}: ${messageOf(error)}`,
        'GITLAB_GIT_FAILED',
        { cause: error },
      )
    }
    let outcome: SubprocessOutcome
    try {
      outcome = await handle.done
    } catch (error) {
      if (merged.aborted) throw merged.reason
      throw new GitLabClientError(
        `git ${args[0] ?? ''} failed in ${cwd}: ${messageOf(error)}`,
        'GITLAB_GIT_FAILED',
        { cause: error },
      )
    }
    const stdout = scrub(handle.collected.stdout?.readFrom(0).text ?? '', token).trim()
    const stderr = scrub(handle.collected.stderr?.readFrom(0).text ?? '', token).trim()
    const code = outcome.exitCode ?? -1
    if (code !== 0) {
      const detail = [stderr, stdout].filter(part => part.length > 0).join('\n')
      throw new GitLabClientError(
        `git ${args[0] ?? ''} failed in ${cwd} with exit code ${code}: ${detail.length > 0 ? detail : 'no output captured'}`,
        'GITLAB_GIT_FAILED',
      )
    }
  }

  private async requireToken(): Promise<string> {
    const resolved = await this.ctx.credentials.resolve(credentialRef(this.config.gitlabTokenEnv))
    if (resolved === undefined) {
      throw new GitLabClientError(
        `GitLab access token is not configured: set the ${this.config.gitlabTokenEnv} environment variable or store the reference with the credentials service`,
        'GITLAB_TOKEN_MISSING',
      )
    }
    return resolved.value
  }
}

function resolveConfig(config: Config): ResolvedConfig {
  const resolved: ResolvedConfig = {
    gitlabTokenEnv: config.gitlabTokenEnv ?? 'GITLAB_TOKEN',
    gitCommand: config.gitCommand ?? 'git',
    timeoutMs: config.timeoutMs ?? 60_000,
    graceMs: config.graceMs ?? 3_000,
    maxOutputBytes: config.maxOutputBytes ?? 65_536,
    maxResponseBytes: config.maxResponseBytes ?? 1_048_576,
  }
  for (const key of ['timeoutMs', 'graceMs', 'maxOutputBytes', 'maxResponseBytes'] as const) {
    const value = resolved[key]
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
      throw new GitLabClientError(
        `gitlab-client ${key} must be a positive safe integer no greater than ${MAX_TIMER_DELAY_MS}`,
        'GITLAB_CLIENT_INVALID',
      )
    }
  }
  return resolved
}

function restUrl(host: string, path: string): string {
  const base = /^https?:\/\//i.test(host) ? host : `https://${host}`
  if (/^https?:\/\//i.test(path)) return path
  const normalizedPath = path.startsWith('/api/v4/') || path.startsWith('/api/v4')
    ? path : `/api/v4/${path.replace(/^\/+/, '')}`
  return new URL(normalizedPath, base.endsWith('/') ? base : `${base}/`).toString()
}

function preview(text: string): string {
  return text.length <= 280 ? text : `${text.slice(0, 280)}…`
}

function scrub(text: string, token: string): string {
  return token.length === 0 ? text : text.split(token).join('<gitlab-token>')
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default GitLabClientService

