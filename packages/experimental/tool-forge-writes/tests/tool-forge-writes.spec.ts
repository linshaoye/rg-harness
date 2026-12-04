import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolExecutionToken } from '@deepseek-ai/dsh-tools/src/contracts.ts'
import { ToolForgeWritesError } from '../src/errors.ts'
import * as ToolForgeWrites from '../src/index.ts'

interface Fixture {
  readonly tools: Record<string, ToolDefinition>
  readonly catalog: FakeProjectCatalog
  readonly gitlab: FakeGitLabClient
}

type ProjectId = string
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

interface ResolvedProject {
  id: ProjectId
  label: string
  layer: string
  gitlabHost: string
  gitlabPath: string
  defaultBranch: string
  localPath: string
  dependsOn: ProjectId[]
}

interface GitLabRestRequest {
  host: string
  path: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: JsonValue
}

class FakeProjectCatalog {
  readonly projects = new Map<string, ResolvedProject>([
    ['frontend', {
      id: 'frontend',
      label: 'Frontend',
      layer: 'frontend',
      gitlabHost: 'gitlab.example.com',
      gitlabPath: 'riil-insight/riil-insight-frontend',
      defaultBranch: 'main',
      localPath: 'D:\\repos\\frontend',
      dependsOn: [],
    }],
  ])

  get(id: string): ResolvedProject {
    const project = this.projects.get(id)
    if (project === undefined) throw new Error(`unknown project "${id}"`)
    return project
  }

  resolve(text: string): ResolvedProject | undefined {
    const needle = text.trim().toLowerCase()
    if (needle.length === 0) return undefined
    return [...this.projects.values()].find(project =>
      project.id === needle
      || project.label.toLowerCase() === needle
      || project.gitlabPath.toLowerCase() === needle,
    )
  }
}

class FakeGitLabClient {
  readonly requests: GitLabRestRequest[] = []
  readonly queue: JsonValue[] = []

  push(value: JsonValue): void {
    this.queue.push(value)
  }

  async rest<T extends JsonValue = JsonValue>(request: GitLabRestRequest): Promise<T> {
    this.requests.push(request)
    const value = this.queue.shift()
    if (value === undefined) throw new Error('missing fake response')
    return value as T
  }
}

function fixture(): Fixture {
  const tools: Record<string, ToolDefinition> = {}
  const catalog = new FakeProjectCatalog()
  const gitlab = new FakeGitLabClient()
  ToolForgeWrites.apply({
    tools: { register: (tool: ToolDefinition) => { tools[tool.name] = tool; return () => {} } },
    projectCatalog: catalog,
    gitlabClient: gitlab,
  } as unknown as Context)
  return { tools, catalog, gitlab }
}

async function run(definition: ToolDefinition, args: unknown): Promise<unknown> {
  return await definition.execute(args as Record<string, unknown>, {
    callId: brandString<ToolCallId>('call-forge-writes'),
    rootCallId: brandString<ToolCallId>('call-forge-writes'),
    name: definition.name,
    arguments: args,
    signal: new AbortController().signal,
    token: Symbol('tool-forge-writes') as ToolExecutionToken,
    deferContext: () => {},
    concludeTurn: () => {},
  })
}

describe('tool-forge-writes', () => {
  it('registers three merge-request write tools', () => {
    const { tools } = fixture()
    expect(Object.keys(tools).sort()).toEqual(['mr_comment', 'mr_create', 'mr_status'])
  })

  it('creates draft merge requests with project defaults', async () => {
    const data = fixture()
    data.gitlab.push({
      iid: 42,
      web_url: 'https://gitlab.example.com/riil-insight/riil-insight-frontend/-/merge_requests/42',
      state: 'opened',
      draft: true,
      title: 'Draft: Add profile page',
      source_branch: 'feature/profile',
      target_branch: 'main',
    })
    const result = await run(data.tools.mr_create!, {
      project: 'Frontend',
      sourceBranch: 'feature/profile',
      title: 'Add profile page',
    })
    expect(result).toEqual({
      projectId: 'frontend',
      iid: 42,
      url: 'https://gitlab.example.com/riil-insight/riil-insight-frontend/-/merge_requests/42',
      state: 'opened',
      draft: true,
      title: 'Draft: Add profile page',
      sourceBranch: 'feature/profile',
      targetBranch: 'main',
    })
    expect(data.gitlab.requests[0]).toMatchObject({
      host: 'gitlab.example.com',
      path: 'projects/riil-insight%2Friil-insight-frontend/merge_requests',
      method: 'POST',
      body: {
        source_branch: 'feature/profile',
        target_branch: 'main',
        title: 'Draft: Add profile page',
        draft: true,
      },
    })
  })

  it('adds merge-request comments', async () => {
    const data = fixture()
    data.gitlab.push({
      id: 501,
      body: 'LGTM',
      created_at: '2026-12-01T10:00:00Z',
      url: 'https://gitlab.example.com/note/501',
    })
    const result = await run(data.tools.mr_comment!, {
      project: 'frontend',
      mrIid: 42,
      body: 'LGTM',
    })
    expect(result).toEqual({
      projectId: 'frontend',
      iid: 42,
      noteId: 501,
      url: 'https://gitlab.example.com/note/501',
      body: 'LGTM',
      createdAt: '2026-12-01T10:00:00Z',
    })
    expect(data.gitlab.requests[0]).toMatchObject({
      path: 'projects/riil-insight%2Friil-insight-frontend/merge_requests/42/notes',
      method: 'POST',
      body: { body: 'LGTM' },
    })
  })

  it('reads merge-request status', async () => {
    const data = fixture()
    data.gitlab.push({
      iid: 42,
      web_url: 'https://gitlab.example.com/riil-insight/riil-insight-frontend/-/merge_requests/42',
      state: 'opened',
      draft: true,
      title: 'Draft: Add profile page',
      source_branch: 'feature/profile',
      target_branch: 'main',
      sha: 'abc123',
      detailed_merge_status: 'can_be_merged',
    })
    const result = await run(data.tools.mr_status!, {
      project: 'frontend',
      mrIid: 42,
    })
    expect(result).toEqual({
      projectId: 'frontend',
      iid: 42,
      url: 'https://gitlab.example.com/riil-insight/riil-insight-frontend/-/merge_requests/42',
      state: 'opened',
      draft: true,
      title: 'Draft: Add profile page',
      sourceBranch: 'feature/profile',
      targetBranch: 'main',
      headSha: 'abc123',
      mergeStatus: 'can_be_merged',
    })
    expect(data.gitlab.requests[0]).toMatchObject({
      path: 'projects/riil-insight%2Friil-insight-frontend/merge_requests/42',
    })
  })

  it('rejects invalid merge request iid', async () => {
    const data = fixture()
    await expect(run(data.tools.mr_status!, { project: 'frontend', mrIid: 0 })).rejects.toThrow(ToolForgeWritesError)
  })
})

