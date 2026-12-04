import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ProjectId, ProjectSummary, ResolvedProject } from '@deepseek-ai/dsh-project-catalog/src/types.ts'
import ContractIndexService, { ContractIndexError } from '../src/index.ts'

class FakeProjectCatalog extends Service {
  constructor(ctx: Context, private readonly projects: ResolvedProject[]) {
    super(ctx, 'projectCatalog')
  }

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
    if (project === undefined) throw new Error(`missing project ${id}`)
    return project
  }
}

let root = ''

afterEach(() => {
  if (root.length > 0) rmSync(root, { recursive: true, force: true })
  root = ''
})

async function mounted(projects: ResolvedProject[]) {
  const ctx = new Context()
  await ctx.plugin(FakeProjectCatalog, projects)
  await ctx.plugin(ContractIndexService)
  return ctx.contractIndex
}

function project(id: string, localPath: string, contracts: ResolvedProject['contracts']): ResolvedProject {
  return {
    id: brandString<ProjectId>(id),
    label: id,
    layer: 'backend',
    gitlabHost: 'gitlab.example.com',
    gitlabPath: `group/${id}`,
    defaultBranch: 'main',
    localPath,
    dependsOn: [],
    ...contracts === undefined ? {} : { contracts },
  }
}

describe('contract-index service', () => {
  it('scans spring-rest controllers', async () => {
    root = mkdtempSync(join(tmpdir(), 'dsh-contract-index-'))
    const repo = join(root, 'appserver')
    mkdirSync(join(repo, 'src', 'main', 'java'), { recursive: true })
    writeFileSync(join(repo, 'src', 'main', 'java', 'UserController.java'), `
@RestController
@RequestMapping("/api/users")
public class UserController {
  @GetMapping("/{id}")
  public User getUser() { return null; }
  @RequestMapping(path="/search", method=RequestMethod.POST)
  public User search() { return null; }
}
`)
    const service = await mounted([project('appserver', repo, { kind: 'spring-rest', paths: ['src/main/java/**/*.java'] })])
    const index = service.indexProject('appserver')
    expect(index.contracts.map(entry => entry.operation)).toContain('GET /api/users/{id}')
    expect(index.contracts.map(entry => entry.operation)).toContain('POST /api/users/search')
  })

  it('scans dubbo annotations and methods', async () => {
    root = mkdtempSync(join(tmpdir(), 'dsh-contract-index-'))
    const repo = join(root, 'mdc')
    mkdirSync(join(repo, 'service'), { recursive: true })
    writeFileSync(join(repo, 'service', 'OrderServiceImpl.java'), `
@DubboService(interfaceClass = com.demo.OrderService.class, version = "1.0.0", group = "demo")
public class OrderServiceImpl implements com.demo.OrderService {
  public String createOrder(String id) { return id; }
}
`)
    const service = await mounted([project('mdc', repo, { kind: 'dubbo-annotation', paths: ['service/**/*.java'] })])
    const index = service.indexProject('mdc')
    expect(index.contracts[0]?.service).toBe('com.demo.OrderService.class')
    expect(index.contracts.map(entry => entry.operation)).toContain('com.demo.OrderService.class#createOrder')
  })

  it('scans openapi paths and applies overrides', async () => {
    root = mkdtempSync(join(tmpdir(), 'dsh-contract-index-'))
    const repo = join(root, 'frontend')
    mkdirSync(join(repo, 'spec'), { recursive: true })
    writeFileSync(join(repo, 'spec', 'api.yaml'), `
openapi: 3.0.0
paths:
  /users:
    get:
      summary: list users
  /users/{id}:
    delete:
      summary: delete user
`)
    writeFileSync(join(repo, 'dsh-contracts.yaml'), `
add:
  - kind: http
    method: POST
    path: /users/import
remove:
  - kind: http
    method: DELETE
    path: /users/{id}
`)
    const service = await mounted([project('frontend', repo, { kind: 'openapi-client', paths: ['spec/**/*.yaml'] })])
    const index = service.indexProject('frontend')
    expect(index.contracts.map(entry => entry.operation)).toContain('GET /users')
    expect(index.contracts.map(entry => entry.operation)).toContain('POST /users/import')
    expect(index.contracts.map(entry => entry.operation)).not.toContain('DELETE /users/{id}')
  })

  it('throws on unsupported scanner kind', async () => {
    root = mkdtempSync(join(tmpdir(), 'dsh-contract-index-'))
    const repo = join(root, 'unknown')
    mkdirSync(repo, { recursive: true })
    const service = await mounted([project('unknown', repo, { kind: 'grpc-proto', paths: ['**/*.proto'] })])
    expect(() => service.indexProject('unknown')).toThrow(ContractIndexError)
  })
})

