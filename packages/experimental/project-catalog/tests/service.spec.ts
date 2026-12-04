import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { CredentialKey, CredentialRecord, CredentialRef } from '@deepseek-ai/dsh-credentials'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type {
  SubprocessHandle, SubprocessSpawnSpec, SubprocessTerminalHandle, SubprocessTerminalSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import ProjectCatalogService from '../src/index.ts'
import { CatalogError } from '../src/errors.ts'
import type { RawProjectSpec } from '../src/types.ts'
import type { CatalogConfig } from '../src/spec.ts'

interface GitResult {
  exitCode: number
  stdout: string
  stderr: string
}

const ok = (stdout = ''): GitResult => ({ exitCode: 0, stdout, stderr: '' })

type StubMode = 'ok' | 'spawn-failure' | 'done-failure' | 'exit-failure'

/** Records commands and simulates a Git repository's branch state. */
class StubSubprocess extends SubprocessRuntime {
  readonly commands: { argv: readonly string[]; cwd: string }[] = []
  branch = 'main'
  readonly localBranches = new Set(['main'])
  readonly remoteBranches = new Set(['main'])
  mode: StubMode = 'ok'
  failureStderr = ''
  /** Porcelain output `git status` reports. */
  changes = ''

  async terminalEnvironment(): Promise<{ platform: 'posix' | 'windows' }> {
    return { platform: 'posix' }
  }

  async resolveExecutable(command: string): Promise<string> {
    return `/bin/${command}`
  }

  async spawnTerminal(_spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    throw new Error('unexpected terminal spawn')
  }

  spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.commands.push({ argv: spec.argv, cwd: spec.cwd })
    if (this.mode === 'spawn-failure') throw new Error('spawn refused')
    const result = this.mode === 'exit-failure'
      ? { exitCode: 128, stdout: '', stderr: this.failureStderr }
      : this.evaluate(spec.argv)
    return {
      stdin: undefined,
      stdout: undefined,
      stderr: undefined,
      control: undefined,
      collected: {
        stdout: { readFrom: () => ({ text: result.stdout, nextOffset: result.stdout.length, lossy: false }) },
        stderr: { readFrom: () => ({ text: result.stderr, nextOffset: result.stderr.length, lossy: false }) },
      },
      done: this.mode === 'done-failure'
        ? Promise.reject(new Error('provider died'))
        : Promise.resolve({ exitCode: result.exitCode, signal: null }),
      terminate: () => {},
      waitForExit: () => Promise.resolve(true),
    }
  }

  private evaluate(argv: readonly string[]): GitResult {
    const gitIndex = argv.findIndex(part => part === 'git' || part.endsWith('/git') || part.endsWith('\\git'))
    if (gitIndex < 0) throw new Error('missing git executable in argv')
    const args: string[] = []
    const tail = argv.slice(gitIndex + 1)
    for (let index = 0; index < tail.length; index += 1) {
      const part = tail[index]
      if (part === '-c') {
        index += 1
        continue
      }
      if (part?.startsWith('http.extraHeader')) continue
      args.push(part as string)
    }
    switch (args[0]) {
      case 'clone': {
        const branch = args[args.indexOf('--branch') + 1] as string
        this.branch = branch
        this.localBranches.add(branch)
        this.remoteBranches.add(branch)
        return ok()
      }
      case 'fetch':
        return ok()
      case 'pull':
        return ok()
      case 'status':
        return ok(this.changes)
      case 'add':
        return ok()
      case 'commit':
        this.changes = ''
        return ok()
      case 'push':
        return ok()
      case 'checkout': {
        const target = args[1] === '-b' ? args[2] as string : args[1] as string
        this.branch = target
        this.localBranches.add(target)
        return ok()
      }
      case 'rev-parse': {
        if (args[1] === '--abbrev-ref') return ok(`${this.branch}\n`)
        if (args[1] === '--short') return ok('abc1234\n')
        const ref = args[3] as string
        if (ref.startsWith('refs/heads/')) {
          return this.localBranches.has(ref.slice('refs/heads/'.length)) ? ok('abc1234\n') : { exitCode: 1, stdout: '', stderr: '' }
        }
        if (ref.startsWith('refs/remotes/origin/')) {
          return this.remoteBranches.has(ref.slice('refs/remotes/origin/'.length)) ? ok('abc1234\n') : { exitCode: 1, stdout: '', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr: '' }
      }
      default:
        throw new Error(`unexpected git command ${String(args[0])}`)
    }
  }
}

class StubCredentials extends CredentialProvider {
  constructor(ctx: Context, private readonly token: string | null) {
    super(ctx)
  }

  async resolve(): Promise<{ value: string; source: string } | undefined> {
    return this.token === null ? undefined : { value: this.token, source: 'stub' }
  }

  async describe(): Promise<{ configured: boolean; writable: boolean }> {
    return { configured: this.token !== null, writable: false }
  }

  async set(_ref: CredentialRef, _value: string): Promise<void> {}

  async unset(_ref: CredentialRef): Promise<void> {}

  async readRecord(): Promise<CredentialRecord | undefined> {
    return undefined
  }

  async describeRecord(): Promise<{ configured: boolean; writable: boolean }> {
    return { configured: false, writable: false }
  }

  async listRecords(): Promise<readonly { key: CredentialKey; kind: CredentialRecord['kind'] }[]> {
    return []
  }

  async modifyRecord(
    _key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    return await mutate(undefined)
  }

  async deleteRecord(): Promise<void> {}
}

function spec(id: string, overrides: Partial<RawProjectSpec> = {}): RawProjectSpec {
  return {
    id,
    label: `${id} label`,
    description: `${id} description`,
    layer: 'backend',
    gitlabHost: 'gitlab.example.com',
    gitlabPath: `group/insight-${id}`,
    defaultBranch: 'main',
    localPath: join(root, `insight-${id}`),
    contracts: { kind: 'spring-rest', paths: ['src/**/*.java'] },
    ...overrides,
  }
}

function config(extra: Partial<CatalogConfig> = {}): CatalogConfig {
  return {
    projects: [
      spec('frontend', { layer: 'frontend' }),
      spec('appserver', { dependsOn: ['mdc'] }),
      spec('mdc', { layer: 'data' }),
    ],
    checkoutRoot: root,
    gitlabTokenEnv: 'GITLAB_TOKEN',
    gitCommand: 'git',
    timeoutMs: 30_000,
    graceMs: 100,
    maxOutputBytes: 65_536,
    ...extra,
  }
}

const contexts: Context[] = []

async function mounted(options: {
  token?: string | null
  extra?: Partial<CatalogConfig>
  seed?: (stub: StubSubprocess) => void
  pool?: MemoryMediaPool
} = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(StubSubprocess)
  const token = options.token === undefined ? 'tok' : options.token
  await ctx.plugin(StubCredentials, token)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(options.pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(ProjectCatalogService, config(options.extra ?? {}))
  const stub = ctx.subprocess as StubSubprocess
  options.seed?.(stub)
  return { ctx, service: ctx.projectCatalog, stub }
}

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-catalog-'))
})

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  rmSync(root, { recursive: true, force: true })
})

describe('project-catalog service', () => {
  it('lists declared projects sorted by id with checkout presence', async () => {
    const { service } = await mounted()
    mkdirSync(join(root, 'insight-mdc', '.git'), { recursive: true })
    const summaries = service.list()
    expect(summaries.map(summary => summary.id)).toEqual(['appserver', 'frontend', 'mdc'])
    expect(summaries.find(summary => summary.id === 'mdc')?.present).toBe(true)
    expect(summaries.find(summary => summary.id === 'frontend')?.present).toBe(false)
    expect(summaries.find(summary => summary.id === 'frontend')?.layer).toBe('frontend')
    expect(summaries.find(summary => summary.id === 'frontend')?.repositoryUrl)
      .toBe('https://gitlab.example.com/group/insight-frontend.git')
  })

  it('get returns resolved projects and throws PROJECT_NOT_FOUND for unknown ids', async () => {
    const { service } = await mounted()
    expect(service.get('frontend').gitlabPath).toBe('group/insight-frontend')
    try {
      service.get('missing')
      expect.unreachable()
    } catch (error) {
      expect((error as CatalogError).code).toBe('PROJECT_NOT_FOUND')
      expect((error as CatalogError).message).toContain('declared ids: frontend, appserver, mdc')
    }
  })

  it('resolve matches exact fields, falls back to substrings, reports ambiguity, and misses', async () => {
    const { service } = await mounted()
    expect(service.resolve('frontend')?.id).toBe('frontend')
    expect(service.resolve('Frontend label')?.id).toBe('frontend')
    expect(service.resolve('group/insight-appserver')?.id).toBe('appserver')
    expect(service.resolve('https://gitlab.example.com/group/insight-appserver.git')?.id).toBe('appserver')
    expect(service.resolve('appserver description')?.id).toBe('appserver')
    expect(service.resolve(join(root, 'insight-mdc'))?.id).toBe('mdc')
    expect(service.resolve('server')?.id).toBe('appserver')
    expect(service.resolve('')).toBeUndefined()
    expect(service.resolve('   ')).toBeUndefined()
    expect(service.resolve('nothing-matches')).toBeUndefined()
  })

  it('throws PROJECT_AMBIGUOUS when several projects match exactly', async () => {
    const { service } = await mounted({
      extra: { projects: [spec('a', { label: 'app' }), spec('b', { label: 'app' })] },
    })
    try {
      service.resolve('app')
      expect.unreachable()
    } catch (error) {
      expect((error as CatalogError).code).toBe('PROJECT_AMBIGUOUS')
      expect((error as CatalogError).message).toContain('a, b')
    }
  })

  it('clones a missing checkout with the token header and reports created', async () => {
    const { service, stub } = await mounted()
    const info = await service.ensureCheckout('frontend')
    expect(info.created).toBe(true)
    expect(info.branch).toBe('main')
    expect(info.commit).toBe('abc1234')
    const clone = stub.commands[0] as { argv: readonly string[]; cwd: string }
    expect(clone.cwd).toBe(root)
    const header = clone.argv.find(part => part.startsWith('http.extraHeader')) as string
    expect(Buffer.from(header.split('Basic ')[1] as string, 'base64').toString()).toBe('oauth2:tok')
    expect(clone.argv).toContain('https://gitlab.example.com/group/insight-frontend.git')
    expect(clone.argv).toContain(join(root, 'insight-frontend'))
  })

  it('fetches an existing checkout and enters the target branch', async () => {
    mkdirSync(join(root, 'insight-frontend', '.git'), { recursive: true })
    const { service, stub } = await mounted({ seed: stub => { stub.branch = 'feature/wip' } })
    const info = await service.ensureCheckout('frontend')
    expect(info.created).toBe(false)
    expect(info.branch).toBe('main')
    expect(stub.commands[0]?.argv.slice(-3)).toEqual(['fetch', '--prune', 'origin'])
    const checkout = stub.commands.find(command => command.argv.includes('checkout'))
    expect(checkout?.argv.slice(-2)).toEqual(['checkout', 'main'])
  })

  it('enters a remote-tracking branch when no local branch exists', async () => {
    mkdirSync(join(root, 'insight-frontend', '.git'), { recursive: true })
    const { service, stub } = await mounted({ seed: stub => { stub.remoteBranches.add('develop') } })
    const info = await service.ensureCheckout('frontend', { branch: 'develop' })
    expect(info.branch).toBe('develop')
    const checkout = stub.commands.find(command => command.argv.includes('--track'))
    expect(checkout?.argv.slice(-5)).toEqual(['checkout', '-b', 'develop', '--track', 'origin/develop'])
  })

  it('checks out an existing local branch directly', async () => {
    mkdirSync(join(root, 'insight-frontend', '.git'), { recursive: true })
    const { service, stub } = await mounted({ seed: stub => { stub.localBranches.add('hotfix') } })
    const info = await service.ensureCheckout('frontend', { branch: 'hotfix' })
    expect(info.branch).toBe('hotfix')
    const checkout = stub.commands.find(command => command.argv.includes('checkout') && command.argv.includes('hotfix'))
    expect(checkout?.argv.slice(-2)).toEqual(['checkout', 'hotfix'])
  })

  it('throws PROJECT_BRANCH_NOT_FOUND when the branch exists nowhere', async () => {
    mkdirSync(join(root, 'insight-frontend', '.git'), { recursive: true })
    const { service } = await mounted()
    await expect(service.ensureCheckout('frontend', { branch: 'ghost' }))
      .rejects.toThrow(new CatalogError(
        `branch "ghost" of project "frontend" exists neither locally nor on origin after fetch`,
        'PROJECT_BRANCH_NOT_FOUND',
      ))
  })

  it('rejects invalid branch names before running git', async () => {
    const { service, stub } = await mounted()
    await expect(service.ensureCheckout('frontend', { branch: '-evil' }))
      .rejects.toThrow(CatalogError)
    expect(stub.commands).toHaveLength(0)
  })

  it('throws GITLAB_TOKEN_MISSING when the reference is unconfigured', async () => {
    const { service } = await mounted({ token: null })
    await expect(service.ensureCheckout('frontend')).rejects.toThrow(CatalogError)
    await expect(service.ensureCheckout('frontend')).rejects.toThrow(/GITLAB_TOKEN/)
  })

  it('wraps spawn failures as PROJECT_GIT_FAILED', async () => {
    const { service } = await mounted({ seed: stub => { stub.mode = 'spawn-failure' } })
    await expect(service.ensureCheckout('frontend')).rejects.toThrow(/spawn refused/)
    await expect(service.ensureCheckout('frontend')).rejects.toThrow(CatalogError)
  })

  it('wraps provider failures after spawn as PROJECT_GIT_FAILED', async () => {
    mkdirSync(join(root, 'insight-frontend', '.git'), { recursive: true })
    const { service } = await mounted({ seed: stub => { stub.mode = 'done-failure' } })
    await expect(service.refresh('frontend')).rejects.toThrow(/provider died/)
  })

  it('scrubs the token from failed command output', async () => {
    mkdirSync(join(root, 'insight-frontend', '.git'), { recursive: true })
    const { service } = await mounted({
      seed: stub => {
        stub.mode = 'exit-failure'
        stub.failureStderr = 'fatal: authentication failed for token tok'
      },
    })
    try {
      await service.refresh('frontend')
      expect.unreachable()
    } catch (error) {
      expect((error as CatalogError).code).toBe('PROJECT_GIT_FAILED')
      expect((error as CatalogError).message).toContain('<gitlab-token>')
      expect((error as CatalogError).message).not.toContain('authentication failed for token tok')
    }
  })

  it('refresh reports status without switching branches and demands a checkout', async () => {
    const { service } = await mounted()
    await expect(service.refresh('frontend')).rejects.toThrow(/no local checkout/)
    mkdirSync(join(root, 'insight-frontend', '.git'), { recursive: true })
    const status = await service.refresh('frontend')
    expect(status.branch).toBe('main')
    expect(status.commit).toBe('abc1234')
  })

  it('status reads branch and commit; PROJECT_NO_CHECKOUT when absent', async () => {
    const { service } = await mounted()
    await expect(service.status('frontend')).rejects.toThrow(CatalogError)
    mkdirSync(join(root, 'insight-frontend', '.git'), { recursive: true })
    const status = await service.status('frontend')
    expect(status.id).toBe('frontend')
    expect(status.branch).toBe('main')
    expect(status.commit).toBe('abc1234')
  })

  it('rejects out-of-range limits at construction', async () => {
    await expect(mounted({ extra: { timeoutMs: 0 } })).rejects.toThrow(/timeoutMs/)
    await expect(mounted({ extra: { timeoutMs: MAX_TIMER_DELAY_MS + 1 } })).rejects.toThrow(/timeoutMs/)
    await expect(mounted({ extra: { graceMs: 1.5 } })).rejects.toThrow(/graceMs/)
  })

  it('saves and lists managed projects', async () => {
    const { service } = await mounted()
    const saved = await service.saveManagedProject({
      name: 'Docs',
      description: 'docs workspace',
      repositoryUrl: 'https://gitlab.example.com/group/docs',
      token: 'tok',
      localPath: join(root, 'docs'),
      defaultBranch: 'main',
    })
    expect(saved.name).toBe('Docs')
    expect(saved.source).toBe('saved')
    const managed = service.listManagedProjects()
    expect(managed.some(project => project.name === 'Docs')).toBe(true)
    expect(managed.find(project => project.id === 'frontend')?.source).toBe('declared')
  })

  it('restores managed projects saved before a restart', async () => {
    const pool = new MemoryMediaPool()
    const first = await mounted({ pool })
    const saved = await first.service.saveManagedProject({
      name: 'Persisted',
      description: 'saved from the UI',
      repositoryUrl: 'https://gitlab.example.com/group/persisted',
      token: 'tok',
      localPath: join(root, 'persisted'),
    })
    await first.ctx.fiber.dispose()

    const restarted = await mounted({ pool })
    const restored = restarted.service.listManagedProjects().find(project => project.id === saved.id)
    expect(restored?.name).toBe('Persisted')
    expect(restored?.description).toBe('saved from the UI')
    expect(restored?.repositoryUrl).toBe('https://gitlab.example.com/group/persisted.git')
    expect(restored?.localPath).toBe(join(root, 'persisted'))
    expect(restored?.defaultBranch).toBe('main')
  })

  it('updates a managed project by cloning then fast-forwarding its current branch', async () => {
    const { service, stub } = await mounted()
    const saved = await service.saveManagedProject({
      name: 'Runtime',
      repositoryUrl: 'https://gitlab.example.com/group/runtime.git',
      token: 'tok',
      localPath: join(root, 'runtime'),
      defaultBranch: 'main',
    })
    const first = await service.updateManagedProject(saved.id)
    expect(first.created).toBe(true)
    expect(first.updated).toBe(true)
    mkdirSync(join(root, 'runtime', '.git'), { recursive: true })
    const second = await service.updateManagedProject(saved.id)
    expect(second.created).toBe(false)
    expect(second.updated).toBe(false)
    const pull = stub.commands.find(command => command.argv.includes('pull'))
    expect(pull?.argv.slice(-5)).toEqual(['pull', '--ff-only', '--prune', 'origin', 'main'])
    expect(pull?.argv.some(part => part.startsWith('http.extraHeader'))).toBe(true)
  })

  it('commits staged and untracked changes with the given message', async () => {
    const { service, stub } = await mounted({ seed: stub => { stub.changes = '?? new.txt\n' } })
    const saved = await service.saveManagedProject({
      name: 'Work',
      repositoryUrl: 'https://gitlab.example.com/group/work.git',
      token: 'tok',
      localPath: join(root, 'work'),
    })
    mkdirSync(join(root, 'work', '.git'), { recursive: true })
    const result = await service.commitManagedProject(saved.id, '  add new file  ')
    expect(result.committed).toBe(true)
    expect(result.branch).toBe('main')
    expect(result.commit).toBe('abc1234')
    expect(stub.commands.some(command => command.argv.slice(-2).join(' ') === 'add --all')).toBe(true)
    const commit = stub.commands.find(command => command.argv.includes('commit'))
    expect(commit?.argv.slice(-3)).toEqual(['commit', '-m', 'add new file'])
  })

  it('reports no commit when the working tree is clean', async () => {
    const { service, stub } = await mounted()
    const saved = await service.saveManagedProject({
      name: 'Clean',
      repositoryUrl: 'https://gitlab.example.com/group/clean.git',
      token: 'tok',
      localPath: join(root, 'clean'),
    })
    mkdirSync(join(root, 'clean', '.git'), { recursive: true })
    const result = await service.commitManagedProject(saved.id, 'nothing')
    expect(result.committed).toBe(false)
    expect(stub.commands.some(command => command.argv.includes('commit'))).toBe(false)
  })

  it('refuses an empty commit message and a missing checkout before running git', async () => {
    const { service, stub } = await mounted()
    const saved = await service.saveManagedProject({
      name: 'Empty',
      repositoryUrl: 'https://gitlab.example.com/group/empty.git',
      token: 'tok',
      localPath: join(root, 'empty'),
    })
    await expect(service.commitManagedProject(saved.id, '   ')).rejects.toThrow(/non-empty commit message/)
    await expect(service.commitManagedProject(saved.id, 'message')).rejects.toThrow(/no local checkout/)
    expect(stub.commands).toHaveLength(0)
  })

  it('pushes the current branch to origin with the token header', async () => {
    const { service, stub } = await mounted()
    const saved = await service.saveManagedProject({
      name: 'Push',
      repositoryUrl: 'https://gitlab.example.com/group/push.git',
      token: 'tok',
      localPath: join(root, 'push'),
      defaultBranch: 'main',
    })
    mkdirSync(join(root, 'push', '.git'), { recursive: true })
    const result = await service.pushManagedProject(saved.id)
    expect(result).toEqual({ id: saved.id, branch: 'main', commit: 'abc1234' })
    const push = stub.commands.find(command => command.argv.includes('push'))
    expect(push?.argv.slice(-4)).toEqual(['push', '--set-upstream', 'origin', 'main'])
    expect(push?.argv.some(part => part.startsWith('http.extraHeader'))).toBe(true)
  })

  it('deletes a saved project durably while keeping its checkout', async () => {
    const pool = new MemoryMediaPool()
    const first = await mounted({ pool })
    const saved = await first.service.saveManagedProject({
      name: 'Gone',
      repositoryUrl: 'https://gitlab.example.com/group/gone.git',
      token: 'tok',
      localPath: join(root, 'gone'),
    })
    mkdirSync(join(root, 'gone', '.git'), { recursive: true })
    const remaining = await first.service.deleteManagedProject(saved.id)
    expect(remaining.some(project => project.id === saved.id)).toBe(false)
    expect(existsSync(join(root, 'gone', '.git'))).toBe(true)
    await first.ctx.fiber.dispose()

    const restarted = await mounted({ pool })
    expect(restarted.service.listManagedProjects().some(project => project.id === saved.id)).toBe(false)
  })

  it('removes a declared project from the runtime list and rejects unknown ids', async () => {
    const { service } = await mounted()
    const remaining = await service.deleteManagedProject('frontend')
    expect(remaining.some(project => project.id === 'frontend')).toBe(false)
    expect(service.get('frontend').gitlabPath).toBe('group/insight-frontend')
    await expect(service.deleteManagedProject('ghost')).rejects.toThrow(/does not exist/)
  })
})
