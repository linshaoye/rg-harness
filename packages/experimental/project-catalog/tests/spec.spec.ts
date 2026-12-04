import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { CatalogError } from '../src/errors.ts'
import { assertBranchName, resolveProjects } from '../src/spec.ts'
import type { RawProjectSpec } from '../src/types.ts'

function spec(id: string, overrides: Partial<RawProjectSpec> = {}): RawProjectSpec {
  return {
    id,
    label: `${id} label`,
    description: `${id} description`,
    layer: 'backend',
    gitlabHost: 'gitlab.example.com',
    gitlabPath: `group/insight-${id}`,
    defaultBranch: 'main',
    localPath: `insight-${id}`,
    ...overrides,
  }
}

describe('assertBranchName', () => {
  it('accepts simple branch names', () => {
    expect(() => assertBranchName('main', 'test')).not.toThrow()
    expect(() => assertBranchName('feature/order-status', 'test')).not.toThrow()
  })

  it('rejects empty, dash-prefixed, whitespace, slash-edge, and traversal names', () => {
    for (const branch of ['', '-main', 'main dev', '/main', 'main/', 'a..b', 'a//b']) {
      expect(() => assertBranchName(branch, 'project "frontend"')).toThrow(CatalogError)
    }
  })
})

describe('resolveProjects', () => {
  it('brands ids, resolves relative paths against checkoutRoot, and keeps absolute paths', () => {
    const resolved = resolveProjects([
      spec('frontend', { localPath: 'insight-frontend' }),
      spec('mdc', { localPath: resolve('/abs/root', 'insight-mdc'), layer: 'data' }),
    ], '/repos')
    expect(resolved.map(project => project.id)).toEqual(['frontend', 'mdc'])
    expect(resolved[0]?.localPath).toBe(resolve('/repos', 'insight-frontend'))
    expect(resolved[1]?.localPath).toBe(resolve('/abs/root', 'insight-mdc'))
    expect(resolved[0]?.dependsOn).toEqual([])
  })

  it('resolves declared dependencies', () => {
    const resolved = resolveProjects([
      spec('frontend'),
      spec('appserver', { dependsOn: ['mdc', 'frontend'] }),
      spec('mdc', { layer: 'data' }),
    ], '/repos')
    expect(resolved.find(project => project.id === 'appserver')?.dependsOn.map(id => String(id)))
      .toEqual(['mdc', 'frontend'])
  })

  it('rejects duplicate ids', () => {
    expect(() => resolveProjects([spec('frontend'), spec('frontend')], '/repos'))
      .toThrow(new CatalogError('project id "frontend" is declared more than once', 'PROJECT_CATALOG_INVALID'))
  })

  it('rejects unknown dependencies', () => {
    expect(() => resolveProjects([spec('frontend', { dependsOn: ['missing'] })], '/repos'))
      .toThrow(new CatalogError('project "frontend" depends on undeclared project "missing"', 'PROJECT_CATALOG_INVALID'))
  })

  it('rejects a relative localPath without checkoutRoot', () => {
    expect(() => resolveProjects([spec('frontend')], undefined))
      .toThrow(CatalogError)
    try {
      resolveProjects([spec('frontend')], undefined)
    } catch (error) {
      expect((error as CatalogError).code).toBe('PROJECT_CATALOG_INVALID')
      expect((error as CatalogError).message).toContain('declare an absolute path or set checkoutRoot')
    }
  })

  it('rejects dependency cycles with the cycle path', () => {
    const raw = [
      spec('frontend', { dependsOn: ['appserver'] }),
      spec('appserver', { dependsOn: ['mdc'] }),
      spec('mdc', { dependsOn: ['frontend'] }),
    ]
    expect(() => resolveProjects(raw, '/repos'))
      .toThrow(/dependencies contain a cycle: frontend -> appserver -> mdc -> frontend/)
  })

  it('accepts a diamond without reporting a cycle', () => {
    const raw = [
      spec('frontend'),
      spec('mdc', { dependsOn: ['frontend'], layer: 'data' }),
      spec('appserver', { dependsOn: ['frontend', 'mdc'] }),
    ]
    expect(() => resolveProjects(raw, '/repos')).not.toThrow()
  })
})
