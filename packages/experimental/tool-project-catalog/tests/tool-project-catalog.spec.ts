import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { CatalogError } from '@deepseek-ai/dsh-project-catalog/src/errors.ts'
import type {
  CheckoutInfo, CheckoutStatus, ManagedProjectSummary, ProjectId, ProjectSummary, ResolvedProject,
} from '@deepseek-ai/dsh-project-catalog/src/types.ts'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolExecutionToken } from '@deepseek-ai/dsh-tools/src/contracts.ts'
import * as ToolProjectCatalog from '../src/index.ts'

interface Fixture {
  readonly tools: Record<string, ToolDefinition>
  readonly catalog: FakeProjectCatalog
}

class FakeProjectCatalog {
  readonly projects = new Map<string, ResolvedProject>([
    ['frontend', {
      id: brandString<ProjectId>('frontend'),
      label: 'Frontend',
      description: 'Frontend web application',
      layer: 'frontend',
      gitlabHost: 'gitlab.example.com',
      gitlabPath: 'riil/frontend',
      defaultBranch: 'main',
      localPath: 'D:\\repos\\frontend',
      dependsOn: [],
    }],
    ['appserver', {
      id: brandString<ProjectId>('appserver'),
      label: 'App Server',
      description: 'Backend service layer',
      layer: 'backend',
      gitlabHost: 'gitlab.example.com',
      gitlabPath: 'riil/appserver',
      defaultBranch: 'develop',
      localPath: 'D:\\repos\\appserver',
      dependsOn: [],
    }],
  ])
  readonly present = new Set<string>(['frontend'])
  readonly branches = new Map<string, string>([['frontend', 'main']])
  refreshCount = 0

  list(): ProjectSummary[] {
    return [...this.projects.values()].map(project => ({
      id: project.id,
      label: project.label,
      ...project.description === undefined ? {} : { description: project.description },
      layer: project.layer,
      gitlabPath: project.gitlabPath,
      repositoryUrl: `https://${project.gitlabHost}/${project.gitlabPath}.git`,
      defaultBranch: project.defaultBranch,
      localPath: project.localPath,
      ...project.model === undefined ? {} : { model: project.model },
      present: this.present.has(project.id),
    }))
  }

  listManagedProjects(): ManagedProjectSummary[] {
    return this.list().map(project => ({
      id: project.id,
      name: project.label,
      ...project.description === undefined ? {} : { description: project.description },
      repositoryUrl: project.repositoryUrl,
      localPath: project.localPath,
      defaultBranch: project.defaultBranch,
      present: project.present,
    }))
  }

  get(id: string): ResolvedProject {
    const project = this.projects.get(id)
    if (project === undefined) throw new CatalogError(`unknown project "${id}"`, 'PROJECT_NOT_FOUND')
    return project
  }

  resolve(text: string): ResolvedProject | undefined {
    const needle = text.trim().toLowerCase()
    if (needle.length === 0) return undefined
    return [...this.projects.values()].find(project =>
      project.id === needle
      || project.label.toLowerCase() === needle
      || project.gitlabPath.toLowerCase() === needle
      || project.gitlabPath.toLowerCase().includes(needle),
    )
  }

  async ensureCheckout(id: string, options: { branch?: string } = {}): Promise<CheckoutInfo> {
    const project = this.get(id)
    const created = !this.present.has(project.id)
    this.present.add(project.id)
    this.branches.set(project.id, options.branch ?? project.defaultBranch)
    const status = await this.status(project.id)
    return { ...status, created }
  }

  async refresh(id: string): Promise<CheckoutStatus> {
    this.refreshCount += 1
    return this.status(id)
  }

  async status(id: string): Promise<CheckoutStatus> {
    const project = this.get(id)
    if (!this.present.has(project.id)) throw new CatalogError(`project "${id}" has no checkout`, 'PROJECT_NO_CHECKOUT')
    return {
      id: project.id,
      localPath: project.localPath,
      branch: this.branches.get(project.id) ?? project.defaultBranch,
      commit: 'abc1234',
    }
  }
}

function fixture(): Fixture {
  const tools: Record<string, ToolDefinition> = {}
  const catalog = new FakeProjectCatalog()
  ToolProjectCatalog.apply({
    tools: { register: (tool: ToolDefinition) => { tools[tool.name] = tool; return () => {} } },
    projectCatalog: catalog,
  } as unknown as Context)
  return { tools, catalog }
}

async function run(
  definition: ToolDefinition,
  args: unknown,
): Promise<unknown> {
  const raw = await definition.execute(args as Record<string, unknown>, {
    callId: brandString<ToolCallId>('call-project-catalog'),
    rootCallId: brandString<ToolCallId>('call-project-catalog'),
    name: definition.name,
    arguments: args,
    signal: new AbortController().signal,
    token: Symbol('tool-project-catalog') as ToolExecutionToken,
    deferContext: () => {},
    concludeTurn: () => {},
  })
  return JSON.parse(raw as string) as unknown
}

describe('tool-project-catalog', () => {
  it('registers all tools', () => {
    const { tools } = fixture()
    expect(Object.keys(tools).sort()).toEqual([
      'gitlab_project_list',
      'project_checkout',
      'project_info',
      'project_list',
      'project_resolve',
      'project_search',
    ])
  })

  it('lists projects with optional filters', async () => {
    const { tools } = fixture()
    const listed = await run(tools.project_list!, {}) as { projects: ProjectSummary[] }
    expect(listed.projects).toHaveLength(2)
    const filtered = await run(tools.project_list!, { layer: 'backend', present: false }) as { projects: ProjectSummary[] }
    expect(filtered.projects.map(project => project.id)).toEqual(['appserver'])
  })

  it('returns managed GitLab projects with combined filters', async () => {
    const { tools } = fixture()
    const listed = await run(tools.gitlab_project_list!, {
      name: 'app',
      description: 'service',
      projectUrl: 'gitlab.example.com',
      present: false,
    }) as { projects: Array<{ name: string; description: string; projectUrl: string }> }
    expect(listed.projects).toEqual([{
      name: 'App Server',
      description: 'Backend service layer',
      projectUrl: 'https://gitlab.example.com/riil/appserver.git',
    }])
    await expect(run(tools.gitlab_project_list!, { limit: 0 })).rejects.toThrow(CatalogError)
  })

  it('resolves and searches projects', async () => {
    const { tools } = fixture()
    const resolved = await run(tools.project_resolve!, { project: 'App Server' }) as { project: { id: string } }
    expect(resolved.project.id).toBe('appserver')
    const searched = await run(tools.project_search!, { query: 'app', limit: 1 }) as { matches: Array<{ id: string }> }
    expect(searched.matches).toHaveLength(1)
    expect(searched.matches[0]?.id).toBe('appserver')
  })

  it('checks out a project and returns checkout state', async () => {
    const { tools } = fixture()
    const checkedOut = await run(tools.project_checkout!, { project: 'appserver', branch: 'feature/x' }) as { checkout: CheckoutInfo }
    expect(checkedOut.checkout).toMatchObject({
      id: 'appserver',
      branch: 'feature/x',
      created: true,
    })
  })

  it('returns project info and refreshes status when requested', async () => {
    const { tools, catalog } = fixture()
    const info = await run(tools.project_info!, { project: 'frontend', refresh: true }) as { status: CheckoutStatus }
    expect(info.status.branch).toBe('main')
    expect(catalog.refreshCount).toBe(1)
    const absent = await run(tools.project_info!, { project: 'appserver' }) as { project: { present: boolean }; status?: CheckoutStatus }
    expect(absent.project.present).toBe(false)
    expect(absent.status).toBeUndefined()
  })

  it('rejects invalid search inputs', async () => {
    const { tools } = fixture()
    await expect(run(tools.project_search!, { query: '   ' })).rejects.toThrow(CatalogError)
    await expect(run(tools.project_search!, { query: 'app', limit: 0 })).rejects.toThrow(CatalogError)
  })
})

