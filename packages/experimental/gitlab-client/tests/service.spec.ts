import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { CredentialKey, CredentialRecord, CredentialRef } from '@deepseek-ai/dsh-credentials'
import { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type {
  SubprocessHandle, SubprocessSpawnSpec, SubprocessTerminalHandle, SubprocessTerminalSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import GitLabClientService, { GitLabClientError } from '../src/index.ts'

interface GitResult {
  exitCode: number
  stdout: string
  stderr: string
}

class StubSubprocess extends SubprocessRuntime {
  readonly commands: Array<{ argv: readonly string[]; cwd: string }> = []
  next: GitResult = { exitCode: 0, stdout: '', stderr: '' }

  async terminalEnvironment(): Promise<{ platform: 'posix' | 'windows' }> {
    return { platform: 'posix' }
  }

  async resolveExecutable(command: string): Promise<string> {
    return `/bin/${command}`
  }

  async spawnTerminal(_spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    throw new Error('unexpected spawnTerminal')
  }

  spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    this.commands.push({ argv: spec.argv, cwd: spec.cwd })
    const result = this.next
    return {
      stdin: undefined,
      stdout: undefined,
      stderr: undefined,
      control: undefined,
      collected: {
        stdout: { readFrom: () => ({ text: result.stdout, nextOffset: result.stdout.length, lossy: false }) },
        stderr: { readFrom: () => ({ text: result.stderr, nextOffset: result.stderr.length, lossy: false }) },
      },
      done: Promise.resolve({ exitCode: result.exitCode, signal: null }),
      terminate: () => {},
      waitForExit: () => Promise.resolve(true),
    }
  }
}

class StubCredentials extends CredentialProvider {
  constructor(ctx: Context, private readonly token: string | undefined) {
    super(ctx)
  }

  async resolve(): Promise<{ value: string; source: string } | undefined> {
    return this.token === undefined ? undefined : { value: this.token, source: 'stub' }
  }

  async describe(): Promise<{ configured: boolean; writable: boolean }> {
    return { configured: this.token !== undefined, writable: false }
  }

  async set(_ref: CredentialRef, _value: string): Promise<void> {}
  async unset(_ref: CredentialRef): Promise<void> {}
  async readRecord(): Promise<CredentialRecord | undefined> { return undefined }
  async describeRecord(): Promise<{ configured: boolean; writable: boolean }> { return { configured: false, writable: false } }
  async listRecords(): Promise<readonly { key: CredentialKey; kind: CredentialRecord['kind'] }[]> { return [] }
  async modifyRecord(
    _key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    return await mutate(undefined)
  }
  async deleteRecord(): Promise<void> {}
}

async function mounted(token: string | null = 'tok') {
  const ctx = new Context()
  await ctx.plugin(StubSubprocess)
  await ctx.plugin(StubCredentials, token === null ? undefined : token)
  await ctx.plugin(GitLabClientService)
  return { ctx, service: ctx.gitlabClient, subprocess: ctx.subprocess as StubSubprocess }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('gitlab-client service', () => {
  it('runs REST with PRIVATE-TOKEN and parses JSON', async () => {
    const { service } = await mounted()
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ 'PRIVATE-TOKEN': 'tok' })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetch)
    const result = await service.rest<{ ok: boolean }>({ host: 'gitlab.example.com', path: 'projects' })
    expect(result).toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('normalizes host and api path forms', async () => {
    const { service } = await mounted()
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      calls.push(String(url))
      return new Response('{}', { status: 200 })
    }))
    await service.rest({ host: 'gitlab.example.com', path: 'projects' })
    await service.rest({ host: 'http://172.17.189.70', path: '/api/v4/projects' })
    await service.rest({ host: 'https://gitlab.example.com', path: 'https://mirror.example/api/v4/projects' })
    expect(calls).toEqual([
      'https://gitlab.example.com/api/v4/projects',
      'http://172.17.189.70/api/v4/projects',
      'https://mirror.example/api/v4/projects',
    ])
  })

  it('fails loud on missing token', async () => {
    const { service } = await mounted(null)
    vi.stubGlobal('fetch', vi.fn())
    await expect(service.rest({ host: 'gitlab.example.com', path: 'projects' })).rejects.toThrow(GitLabClientError)
    await expect(service.clone({ cwd: 'D:\\repos', remoteUrl: 'https://gitlab.example.com/group/repo.git', targetPath: 'repo' }))
      .rejects.toThrow(/GITLAB_TOKEN/)
  })

  it('scrubs token from failed REST diagnostics', async () => {
    const { service } = await mounted('tok')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad token tok', { status: 401 })))
    await expect(service.rest({ host: 'gitlab.example.com', path: 'projects' })).rejects.toThrow('<gitlab-token>')
  })

  it('runs clone with extraHeader auth and fetch without remote URL auth', async () => {
    const { service, subprocess } = await mounted('tok')
    await service.clone({
      cwd: 'D:\\repos',
      remoteUrl: 'https://gitlab.example.com/group/repo.git',
      targetPath: 'D:\\repos\\repo',
      branch: 'main',
    })
    await service.fetch({ cwd: 'D:\\repos\\repo' })
    expect(subprocess.commands[0]?.argv).toContain('-c')
    const auth = subprocess.commands[0]?.argv.find(part => String(part).startsWith('http.extraHeader=Authorization: Basic ')) as string
    expect(Buffer.from(auth.split('Basic ')[1] as string, 'base64').toString('utf8')).toBe('oauth2:tok')
    expect(subprocess.commands[1]?.argv.slice(-3)).toEqual(['fetch', '--prune', 'origin'])
  })

  it('scrubs token from git failure output', async () => {
    const { service, subprocess } = await mounted('tok')
    subprocess.next = { exitCode: 128, stdout: '', stderr: 'fatal: bad token tok' }
    await expect(service.fetch({ cwd: 'D:\\repos\\repo' })).rejects.toThrow('<gitlab-token>')
  })
})

