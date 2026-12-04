/**
 * Git command execution over the subprocess seam: bounded output, explicit
 * deadlines, GitLab access-token headers, and token scrubbing.
 * @module @deepseek-ai/dsh-project-catalog/git
 */

import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { CatalogError } from './errors.ts'

/** Resource limits of one Git runner, owned by the catalog config. */
export interface GitRunnerLimits {
  /** Deadline in milliseconds for one command. */
  timeoutMs: number
  /** Subprocess termination grace in milliseconds. */
  graceMs: number
  /** Maximum captured bytes per subprocess output stream. */
  maxOutputBytes: number
}

/** One explicit Git command request; no shell interpretation happens here. */
export interface GitRunRequest {
  /** Working directory for the child. */
  cwd: string
  /** Arguments after the executable, e.g. `['fetch', '--prune', 'origin']`. */
  args: string[]
  /** GitLab access token; present adds the Authorization header and scrubs captured output. */
  token?: string
  /** Exit codes treated as success besides 0, e.g. 1 for `rev-parse --verify --quiet`. */
  allowedExitCodes?: number[]
  /** Cancellation; combined with the configured deadline. */
  signal?: AbortSignal
}

/** Captured output and exit facts of one closed Git command. */
export interface GitRunResult {
  stdout: string
  stderr: string
  /** Exit code; -1 when the process died from a signal. */
  exitCode: number
}

/** Runs bounded Git commands through the mounted subprocess provider. */
export class GitRunner {
  constructor(
    private readonly subprocess: SubprocessRuntime,
    private readonly gitCommand: string,
    private readonly limits: GitRunnerLimits,
  ) {}

  /**
   * Run one Git command to completion.
   * @param request - the fully specified command.
   * @returns captured output and exit facts.
   * @throws {CatalogError} `PROJECT_GIT_FAILED` when the command fails to run, exits non-zero outside
   *   `allowedExitCodes`, or dies from a signal.
   */
  async run(request: GitRunRequest): Promise<GitRunResult> {
    let handle: SubprocessHandle
    try {
      const executable = await this.subprocess.resolveExecutable(this.gitCommand)
      const argv = request.token === undefined
        ? [executable, ...request.args]
        : [executable, '-c', authorizationArgument(request.token), ...request.args]
      const deadline = AbortSignal.timeout(this.limits.timeoutMs)
      const signal = request.signal === undefined ? deadline : AbortSignal.any([request.signal, deadline])
      handle = this.subprocess.spawn({
        argv,
        cwd: request.cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: this.limits.maxOutputBytes },
          stderr: { maxBytes: this.limits.maxOutputBytes },
        },
        graceMs: this.limits.graceMs,
        signal,
      })
    } catch (error) {
      throw new CatalogError(gitStartFailure(request, error), 'PROJECT_GIT_FAILED', { cause: error })
    }
    let outcome: SubprocessOutcome
    try {
      outcome = await handle.done
    } catch (error) {
      throw new CatalogError(gitStartFailure(request, error), 'PROJECT_GIT_FAILED', { cause: error })
    }
    const scrub = scrubber(request.token)
    const stdout = scrub(handle.collected.stdout?.readFrom(0).text ?? '')
    const stderr = scrub(handle.collected.stderr?.readFrom(0).text ?? '')
    const exitCode = outcome.exitCode ?? -1
    if (exitCode !== 0 && !(request.allowedExitCodes?.includes(exitCode) ?? false)) {
      const detail = [stderr.trim(), stdout.trim()].filter(part => part.length > 0).join('\n')
      throw new CatalogError(
        `git ${request.args[0] ?? ''} failed in ${request.cwd} with exit code ${outcome.exitCode}: `
          + (detail.length > 0 ? detail : 'no output captured'),
        'PROJECT_GIT_FAILED',
      )
    }
    return { stdout, stderr, exitCode }
  }
}

function gitStartFailure(request: GitRunRequest, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error)
  return `git ${request.args[0] ?? ''} failed to run in ${request.cwd}: ${reason}`
}

function authorizationArgument(token: string): string {
  return `http.extraHeader=Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString('base64')}`
}

function scrubber(token: string | undefined): (text: string) => string {
  if (token === undefined || token.length === 0) return text => text
  return text => text.split(token).join('<gitlab-token>')
}
