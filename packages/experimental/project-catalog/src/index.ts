/**
 * Declared catalog of GitLab development projects: lookup, free-text resolve,
 * and checkout/fetch/branch orchestration over the subprocess seam.
 */

import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CatalogError } from './errors.ts'
import { GitRunner } from './git.ts'
import { CatalogConfigSchema, assertBranchName, resolveProjects } from './spec.ts'
import { projectCatalogDomain } from './store.ts'
import type { CatalogConfig } from './spec.ts'
import type {
  CheckoutInfo, CheckoutStatus, EnsureCheckoutOptions, ManagedProject, ManagedProjectCommitResult, ManagedProjectPushResult,
  ManagedProjectSummary, ManagedProjectUpdateResult, ProjectSummary, ResolvedProject, SaveManagedProjectRequest,
} from './types.ts'

export type {
  CheckoutInfo, CheckoutStatus, EnsureCheckoutOptions, ProjectContracts, ProjectDevCommands,
  ManagedProject, ManagedProjectCommitResult, ManagedProjectPushResult, ManagedProjectSource, ManagedProjectSummary,
  ManagedProjectUpdateResult, ProjectId, ProjectSummary, RawProjectSpec, ResolvedProject, SaveManagedProjectRequest,
} from './types.ts'
export type { CatalogConfig } from './spec.ts'
export { CatalogError, type CatalogErrorCode } from './errors.ts'
export type { GitRunRequest, GitRunResult, GitRunnerLimits } from './git.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    projectCatalog: ProjectCatalogService
  }
}

/**
 * Operator-declared directory of GitLab projects. The catalog validates its
 * declaration at load (unique ids, resolvable paths, existing and acyclic
 * dependencies), resolves free text to a project, and drives clone, fetch,
 * and branch entry with the configured GitLab access token.
 */
export class ProjectCatalogService extends TypertRemoteService {
  static inject = ['typert', 'subprocess', 'credentials', 'storageDomain']

  static Config = CatalogConfigSchema

  private readonly config: CatalogConfig
  private readonly projects = new Map<string, ResolvedProject>()
  private readonly managedProjects = new Map<string, ManagedProject>()
  private readonly git: GitRunner
  private managedTable?: KvTable<string, ManagedProject>

  constructor(ctx: Context, config: CatalogConfig) {
    super(ctx, 'projectCatalog')
    for (const key of ['timeoutMs', 'graceMs', 'maxOutputBytes'] as const) {
      const value = config[key]
      if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
        throw new CatalogError(
          `project-catalog ${key} must be a positive integer no greater than ${MAX_TIMER_DELAY_MS}`,
          'PROJECT_CATALOG_INVALID',
        )
      }
    }
    this.config = config
    for (const project of resolveProjects(config.projects, config.checkoutRoot)) {
      this.projects.set(project.id, project)
      this.managedProjects.set(project.id, {
        id: project.id,
        name: project.label,
        ...project.description === undefined ? {} : { description: project.description },
        repositoryUrl: gitlabRepositoryUrl(project),
        localPath: project.localPath,
        defaultBranch: project.defaultBranch,
        tokenRef: config.gitlabTokenEnv,
      })
    }
    this.git = new GitRunner(ctx.subprocess, config.gitCommand, {
      timeoutMs: config.timeoutMs,
      graceMs: config.graceMs,
      maxOutputBytes: config.maxOutputBytes,
    })
  }

  /** Open the managed-project table and restore projects saved by earlier processes. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(projectCatalogDomain)
    this.ctx.effect(() => () => domain.close(), 'projectCatalog.domainClose')
    this.managedTable = domain.table('managed')
    for (const [, project] of this.managedTable.entries()) this.managedProjects.set(project.id, project)
  }

  /**
   * List every declared project ordered by id.
   * @returns summaries with current checkout presence.
   */
  list(): ProjectSummary[] {
    return [...this.projects.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(project => ({
        id: project.id,
        label: project.label,
        ...project.description === undefined ? {} : { description: project.description },
        layer: project.layer,
        gitlabPath: project.gitlabPath,
        repositoryUrl: gitlabRepositoryUrl(project),
        defaultBranch: project.defaultBranch,
        localPath: project.localPath,
        ...project.model === undefined ? {} : { model: project.model },
        present: this.hasCheckout(project),
      }))
  }

  /**
   * Get one declared project by id.
   * @param id - declared project id.
   * @returns the resolved project.
   * @throws {CatalogError} `PROJECT_NOT_FOUND` when the id is not declared.
   */
  get(id: string): ResolvedProject {
    const project = this.projects.get(id)
    if (project === undefined) {
      throw new CatalogError(
        `unknown project id "${id}"; declared ids: ${[...this.projects.keys()].join(', ') || '(none)'}`,
        'PROJECT_NOT_FOUND',
      )
    }
    return project
  }

  /**
   * Resolve free text to one project. Exact matches cover id, label, GitLab
   * project path, its short repository name, and the checkout path; labels
   * matching several projects fail ambiguous. Without an exact match the
   * first project whose id, label, or GitLab path contains the text wins.
   * @param text - free text, e.g. from a user message.
   * @returns the resolved project, or `undefined` when nothing matches.
   * @throws {CatalogError} `PROJECT_AMBIGUOUS` when several projects match exactly.
   */
  resolve(text: string): ResolvedProject | undefined {
    const needle = text.trim().toLowerCase()
    if (needle.length === 0) return undefined
    const exact = [...this.projects.values()].filter(project => (
      project.id === needle
      || project.label.toLowerCase() === needle
      || project.description?.toLowerCase() === needle
      || project.gitlabPath.toLowerCase() === needle
      || gitlabRepositoryUrl(project).toLowerCase() === needle
      || project.gitlabPath.toLowerCase().endsWith(`/${needle}`)
      || project.localPath.toLowerCase() === needle
      || basename(project.localPath).toLowerCase() === needle
    ))
    if (exact.length === 1) return exact[0]
    if (exact.length > 1) {
      throw new CatalogError(
        `"${text}" matches multiple projects: ${exact.map(project => project.id).join(', ')}`,
        'PROJECT_AMBIGUOUS',
      )
    }
    return [...this.projects.values()].find(project =>
      project.label.toLowerCase().includes(needle)
      || project.description?.toLowerCase().includes(needle) === true
      || project.id.includes(needle)
      || project.gitlabPath.toLowerCase().includes(needle)
      || gitlabRepositoryUrl(project).toLowerCase().includes(needle),
    )
  }

  /**
   * Ensure one project has a local checkout on a branch: clone when absent,
   * otherwise fetch `--prune`, then enter the branch — an existing local
   * branch directly, otherwise a tracking branch off `origin/<branch>`.
   * @param id - declared project id.
   * @param options - target branch; defaults to the project's `defaultBranch`.
   * @param signal - cancellation of the whole sequence.
   * @returns checkout facts and whether this call cloned.
   * @throws {CatalogError} `GITLAB_TOKEN_MISSING` without a token, `PROJECT_CATALOG_INVALID` for an
   *   invalid branch name, `PROJECT_GIT_FAILED` for a failed command, or `PROJECT_BRANCH_NOT_FOUND`
   *   when the branch exists neither locally nor on origin after fetch.
   */
  async ensureCheckout(id: string, options: EnsureCheckoutOptions = {}, signal?: AbortSignal): Promise<CheckoutInfo> {
    const project = this.get(id)
    const branch = options.branch ?? project.defaultBranch
    assertBranchName(branch, `project "${project.id}"`)
    const token = await this.requireToken()
    const created = !this.hasCheckout(project)
    if (created) {
      await mkdir(dirname(project.localPath), { recursive: true })
      await this.git.run({
        cwd: dirname(project.localPath),
        args: ['clone', '--branch', branch, `https://${project.gitlabHost}/${project.gitlabPath}.git`, project.localPath],
        token,
        ...signalOption(signal),
      })
    } else {
      await this.git.run({ cwd: project.localPath, args: ['fetch', '--prune', 'origin'], token, ...signalOption(signal) })
    }
    const status = await this.enterBranch(project, branch, token, signal)
    return { ...status, created }
  }

  /**
   * Fetch one project's existing checkout and report where it stands; never
   * switches branches.
   * @param id - declared project id.
   * @param signal - cancellation of the fetch.
   * @returns current branch and commit.
   * @throws {CatalogError} `PROJECT_NO_CHECKOUT` without a local checkout, `GITLAB_TOKEN_MISSING`
   *   without a token, or `PROJECT_GIT_FAILED` for a failed command.
   */
  async refresh(id: string, signal?: AbortSignal): Promise<CheckoutStatus> {
    const project = this.get(id)
    if (!this.hasCheckout(project)) {
      throw new CatalogError(noCheckoutMessage(project), 'PROJECT_NO_CHECKOUT')
    }
    const token = await this.requireToken()
    await this.git.run({ cwd: project.localPath, args: ['fetch', '--prune', 'origin'], token, ...signalOption(signal) })
    return this.statusOf(project, signal)
  }

  /**
   * Report the current branch and commit of one project's local checkout.
   * @param id - declared project id.
   * @param signal - cancellation of the reads.
   * @returns current branch and abbreviated commit.
   * @throws {CatalogError} `PROJECT_NO_CHECKOUT` without a local checkout.
   */
  async status(id: string, signal?: AbortSignal): Promise<CheckoutStatus> {
    const project = this.get(id)
    if (!this.hasCheckout(project)) {
      throw new CatalogError(noCheckoutMessage(project), 'PROJECT_NO_CHECKOUT')
    }
    return this.statusOf(project, signal)
  }

  /**
   * List runtime-managed GitLab projects saved from the UI or seeded from declarations; saved projects are
   * restored from durable storage at startup.
   * @returns summaries sorted by name, each naming its source.
   */
  @Remote
  listManagedProjects(): ManagedProjectSummary[] {
    return [...this.managedProjects.values()]
      .sort((left, right) => compareText(left.name, right.name))
      .map(project => this.summaryOf(project))
  }

  /**
   * Create or update one runtime-managed project and persist it for later processes.
   * @param request - form payload from the management UI.
   * @returns the saved project summary.
   */
  @Remote
  async saveManagedProject(request: SaveManagedProjectRequest): Promise<ManagedProjectSummary> {
    const name = request.name.trim()
    if (name.length === 0) {
      throw new CatalogError('managed project name must not be empty', 'PROJECT_CATALOG_INVALID')
    }
    const repositoryUrl = normalizeRepositoryUrl(request.repositoryUrl)
    const defaultBranch = request.defaultBranch?.trim() || 'main'
    assertBranchName(defaultBranch, `managed project "${name}"`)
    const projectId = request.id ?? this.nextManagedProjectId(name)
    const existing = request.id === undefined ? undefined : this.managedProjects.get(request.id)
    if (request.id !== undefined && existing === undefined) {
      throw new CatalogError(`managed project "${request.id}" does not exist`, 'PROJECT_NOT_FOUND')
    }
    const localPath = resolveManagedLocalPath(request.localPath, this.config.checkoutRoot, repositoryUrl, projectId)
    const tokenRef = existing?.tokenRef ?? managedTokenRef(projectId)
    if (request.token !== undefined && request.token.trim().length > 0) {
      await this.ctx.credentials.set(credentialRef(tokenRef), request.token)
    } else if (existing === undefined) {
      throw new CatalogError('managed project token is required when creating a project', 'PROJECT_CATALOG_INVALID')
    }
    const saved: ManagedProject = {
      id: projectId,
      name,
      ...request.description?.trim() ? { description: request.description.trim() } : {},
      repositoryUrl,
      localPath,
      defaultBranch,
      tokenRef,
    }
    await this.requireManagedTable().put(projectId, saved)
    this.managedProjects.set(projectId, saved)
    return this.summaryOf(saved)
  }

  /**
   * Delete one managed project from the list and its durable record. A project the profile configuration declares
   * leaves only this runtime list, so it returns after a restart; a checkout directory on disk is never removed.
   * The access token is removed only when this service created its credential reference.
   * @param id - managed project id.
   * @returns the remaining summaries.
   * @throws {CatalogError} `PROJECT_NOT_FOUND` for an unknown id, or `PROJECT_CREDENTIALS_FAILED` when the stored
   *   token cannot be removed.
   */
  @Remote
  async deleteManagedProject(id: string): Promise<ManagedProjectSummary[]> {
    const project = this.requireManaged(id)
    if (project.tokenRef === managedTokenRef(project.id)) {
      try {
        await this.ctx.credentials.unset(credentialRef(project.tokenRef))
      } catch (error) {
        throw new CatalogError(
          `managed project "${id}" token could not be removed from ${project.tokenRef}: ${messageOfError(error)}`,
          'PROJECT_CREDENTIALS_FAILED',
          { cause: error },
        )
      }
    }
    if (!this.projects.has(id)) await this.requireManagedTable().delete(id)
    this.managedProjects.delete(id)
    return this.listManagedProjects()
  }

  /**
   * Update one managed project checkout: clone it when absent, otherwise fetch and fast-forward the current branch
   * from `origin`. A diverged branch is refused instead of merged, so local commits are never rewritten by the UI.
   * @param id - managed project id.
   * @returns the branch and commit after the update, whether this call cloned, and whether HEAD moved.
   * @throws {CatalogError} `PROJECT_NOT_FOUND` for an unknown id, `GITLAB_TOKEN_MISSING` without a token,
   *   `PROJECT_NOT_ON_BRANCH` for a detached HEAD, or `PROJECT_GIT_FAILED` when Git refuses the update.
   */
  @Remote
  async updateManagedProject(id: string): Promise<ManagedProjectUpdateResult> {
    const project = this.requireManaged(id)
    const token = await this.requireManagedToken(project)
    const created = !hasCheckout(project.localPath)
    let before: string | undefined
    if (created) {
      await mkdir(dirname(project.localPath), { recursive: true })
      await this.git.run({
        cwd: dirname(project.localPath),
        args: ['clone', '--branch', project.defaultBranch, project.repositoryUrl, project.localPath],
        token,
      })
    } else {
      before = await this.headCommit(project.localPath)
      const branch = requireBranch(await this.currentBranch(project.localPath), project.id)
      await this.git.run({
        cwd: project.localPath,
        args: ['pull', '--ff-only', '--prune', 'origin', branch],
        token,
      })
    }
    const branch = requireBranch(await this.currentBranch(project.localPath), project.id)
    const commit = await this.headCommit(project.localPath)
    return { id: project.id, branch, commit, created, updated: created || commit !== before }
  }

  /**
   * Commit every change in one managed project checkout, including untracked files.
   * @param id - managed project id.
   * @param message - commit message; surrounding whitespace is dropped.
   * @returns the branch, the current commit, and whether this call created a commit.
   * @throws {CatalogError} `PROJECT_NOT_FOUND` for an unknown id, `PROJECT_CATALOG_INVALID` for an empty message,
   *   `PROJECT_NO_CHECKOUT` without a checkout, `PROJECT_NOT_ON_BRANCH` for a detached HEAD, or
   *   `PROJECT_GIT_FAILED` when Git refuses to stage or commit.
   */
  @Remote
  async commitManagedProject(id: string, message: string): Promise<ManagedProjectCommitResult> {
    const project = this.requireManaged(id)
    const text = message.trim()
    if (text.length === 0) {
      throw new CatalogError(`managed project "${id}" needs a non-empty commit message`, 'PROJECT_CATALOG_INVALID')
    }
    this.requireManagedCheckout(project)
    const branch = requireBranch(await this.currentBranch(project.localPath), project.id)
    const changes = (await this.git.run({ cwd: project.localPath, args: ['status', '--porcelain'] })).stdout
    if (changes.trim().length === 0) {
      return { id: project.id, branch, commit: await this.headCommit(project.localPath), committed: false }
    }
    await this.git.run({ cwd: project.localPath, args: ['add', '--all'] })
    await this.git.run({ cwd: project.localPath, args: ['commit', '-m', text] })
    return { id: project.id, branch, commit: await this.headCommit(project.localPath), committed: true }
  }

  /**
   * Push the current branch of one managed project checkout to `origin`, setting the upstream when it has none.
   * @param id - managed project id.
   * @returns the branch and the commit now on `origin`.
   * @throws {CatalogError} `PROJECT_NOT_FOUND` for an unknown id, `PROJECT_NO_CHECKOUT` without a checkout,
   *   `PROJECT_NOT_ON_BRANCH` for a detached HEAD, `GITLAB_TOKEN_MISSING` without a token, or
   *   `PROJECT_GIT_FAILED` when Git refuses the push.
   */
  @Remote
  async pushManagedProject(id: string): Promise<ManagedProjectPushResult> {
    const project = this.requireManaged(id)
    this.requireManagedCheckout(project)
    const token = await this.requireManagedToken(project)
    const branch = requireBranch(await this.currentBranch(project.localPath), project.id)
    await this.git.run({ cwd: project.localPath, args: ['push', '--set-upstream', 'origin', branch], token })
    return { id: project.id, branch, commit: await this.headCommit(project.localPath) }
  }

  /** One public row for a managed project, naming whether the profile configuration or the UI owns it. */
  private summaryOf(project: ManagedProject): ManagedProjectSummary {
    return {
      id: project.id,
      name: project.name,
      ...project.description === undefined ? {} : { description: project.description },
      repositoryUrl: project.repositoryUrl,
      localPath: project.localPath,
      defaultBranch: project.defaultBranch,
      present: hasCheckout(project.localPath),
      source: this.projects.has(project.id) ? 'declared' : 'saved',
    }
  }

  private requireManaged(id: string): ManagedProject {
    const project = this.managedProjects.get(id)
    if (project === undefined) {
      throw new CatalogError(`managed project "${id}" does not exist`, 'PROJECT_NOT_FOUND')
    }
    return project
  }

  private requireManagedCheckout(project: ManagedProject): void {
    if (!hasCheckout(project.localPath)) {
      throw new CatalogError(
        `managed project "${project.id}" has no local checkout at ${project.localPath}; update it first`,
        'PROJECT_NO_CHECKOUT',
      )
    }
  }

  private async currentBranch(localPath: string): Promise<string> {
    return (await this.git.run({ cwd: localPath, args: ['rev-parse', '--abbrev-ref', 'HEAD'] })).stdout.trim()
  }

  private async headCommit(localPath: string): Promise<string> {
    return (await this.git.run({ cwd: localPath, args: ['rev-parse', '--short', 'HEAD'] })).stdout.trim()
  }

  private async statusOf(project: ResolvedProject, signal?: AbortSignal): Promise<CheckoutStatus> {
    const branch = (await this.git.run({
      cwd: project.localPath, args: ['rev-parse', '--abbrev-ref', 'HEAD'], ...signalOption(signal),
    })).stdout.trim()
    const commit = (await this.git.run({
      cwd: project.localPath, args: ['rev-parse', '--short', 'HEAD'], ...signalOption(signal),
    })).stdout.trim()
    return { id: project.id, localPath: project.localPath, branch, commit }
  }

  private async enterBranch(
    project: ResolvedProject,
    branch: string,
    token: string,
    signal?: AbortSignal,
  ): Promise<CheckoutStatus> {
    const current = (await this.git.run({
      cwd: project.localPath, args: ['rev-parse', '--abbrev-ref', 'HEAD'], ...signalOption(signal),
    })).stdout.trim()
    if (current === branch) return this.statusOf(project, signal)
    if (await this.refExists(project.localPath, `refs/heads/${branch}`, signal)) {
      await this.git.run({ cwd: project.localPath, args: ['checkout', branch], token, ...signalOption(signal) })
    } else if (await this.refExists(project.localPath, `refs/remotes/origin/${branch}`, signal)) {
      await this.git.run({
        cwd: project.localPath,
        args: ['checkout', '-b', branch, '--track', `origin/${branch}`],
        token,
        ...signalOption(signal),
      })
    } else {
      throw new CatalogError(
        `branch "${branch}" of project "${project.id}" exists neither locally nor on origin after fetch`,
        'PROJECT_BRANCH_NOT_FOUND',
      )
    }
    return this.statusOf(project, signal)
  }

  private async refExists(cwd: string, ref: string, signal?: AbortSignal): Promise<boolean> {
    const result = await this.git.run({
      cwd, args: ['rev-parse', '--verify', '--quiet', ref], allowedExitCodes: [1], ...signalOption(signal),
    })
    return result.stdout.trim().length > 0
  }

  private hasCheckout(project: ResolvedProject): boolean {
    return hasCheckout(project.localPath)
  }

  private async requireToken(): Promise<string> {
    const resolved = await this.ctx.credentials.resolve(credentialRef(this.config.gitlabTokenEnv))
    if (resolved === undefined) {
      throw new CatalogError(
        `GitLab access token is not configured: set the ${this.config.gitlabTokenEnv} environment variable`
          + ' or store the reference with the credentials service',
        'GITLAB_TOKEN_MISSING',
      )
    }
    return resolved.value
  }

  private async requireManagedToken(project: ManagedProject): Promise<string> {
    const resolved = await this.ctx.credentials.resolve(credentialRef(project.tokenRef))
    if (resolved === undefined) {
      throw new CatalogError(
        `managed project "${project.id}" token is not configured in ${project.tokenRef}`,
        'GITLAB_TOKEN_MISSING',
      )
    }
    return resolved.value
  }

  private requireManagedTable(): KvTable<string, ManagedProject> {
    /* v8 ignore next -- Service.init assigns the table before the service becomes injectable */
    if (this.managedTable === undefined) throw new Error('project catalog managed-project storage is not initialized')
    return this.managedTable
  }

  private nextManagedProjectId(name: string): string {
    const base = slug(name)
    if (!this.managedProjects.has(base)) return base
    let index = 2
    for (;;) {
      const candidate = `${base}-${index}`
      if (!this.managedProjects.has(candidate)) return candidate
      index += 1
    }
  }
}

function noCheckoutMessage(project: ResolvedProject): string {
  return `project "${project.id}" has no local checkout at ${project.localPath}; call ensureCheckout first`
}

function requireBranch(branch: string, id: string): string {
  if (branch === 'HEAD' || branch.length === 0) {
    throw new CatalogError(
      `managed project "${id}" has a detached HEAD; check out a branch before updating or pushing`,
      'PROJECT_NOT_ON_BRANCH',
    )
  }
  return branch
}

function messageOfError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function signalOption(signal: AbortSignal | undefined): { signal?: AbortSignal } {
  return signal === undefined ? {} : { signal }
}

function hasCheckout(localPath: string): boolean {
  return existsSync(join(localPath, '.git'))
}

function gitlabRepositoryUrl(project: Pick<ResolvedProject, 'gitlabHost' | 'gitlabPath'>): string {
  return `https://${project.gitlabHost}/${project.gitlabPath}.git`
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function managedTokenRef(id: string): string {
  return `PROJECT_CATALOG_MANAGED_${id.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`
}

function slug(name: string): string {
  const lowered = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return lowered.length > 0 ? lowered : 'project'
}

function resolveManagedLocalPath(
  localPath: string | undefined,
  checkoutRoot: string | undefined,
  repositoryUrl: string,
  id: string,
): string {
  const explicit = localPath?.trim()
  if (explicit !== undefined && explicit.length > 0) return explicit
  if (checkoutRoot === undefined) {
    throw new CatalogError(
      `managed project "${id}" requires localPath when checkoutRoot is not configured`,
      'PROJECT_CATALOG_INVALID',
    )
  }
  const name = repositoryName(repositoryUrl)
  return join(checkoutRoot, name)
}

function normalizeRepositoryUrl(url: string): string {
  const value = url.trim()
  if (value.length === 0) throw new CatalogError('managed project repositoryUrl must not be empty', 'PROJECT_CATALOG_INVALID')
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch (error) {
    throw new CatalogError(
      `managed project repositoryUrl is invalid: ${value}`,
      'PROJECT_CATALOG_INVALID',
      error instanceof Error ? { cause: error } : undefined,
    )
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CatalogError(`managed project repositoryUrl must use http or https: ${value}`, 'PROJECT_CATALOG_INVALID')
  }
  if (!parsed.pathname.endsWith('.git')) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}.git`
  }
  return parsed.toString()
}

function repositoryName(repositoryUrl: string): string {
  const path = new URL(repositoryUrl).pathname
  const segment = path.split('/').filter(part => part.length > 0).pop()
  if (segment === undefined) return 'project'
  return segment.replace(/\.git$/i, '') || 'project'
}

export default ProjectCatalogService
