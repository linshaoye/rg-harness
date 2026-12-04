/**
 * Catalog configuration schema and load-time resolution: branded ids, absolute
 * local paths, dependency existence, and acyclicity.
 * @module @deepseek-ai/dsh-project-catalog/spec
 */

import { isAbsolute, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { CatalogError } from './errors.ts'
import type { ProjectId, RawProjectSpec, ResolvedProject } from './types.ts'

/** Project-catalog service configuration. */
export interface CatalogConfig {
  /** Declared projects; at least one is required. */
  projects: RawProjectSpec[]
  /** Base directory that relative `localPath` values resolve against. */
  checkoutRoot?: string
  /** Credential reference (environment-variable name) holding the GitLab access token. */
  gitlabTokenEnv: string
  /** Git executable name or path. */
  gitCommand: string
  /** Deadline in milliseconds for one Git command. */
  timeoutMs: number
  /** Subprocess termination grace in milliseconds. */
  graceMs: number
  /** Maximum captured bytes per Git subprocess output stream. */
  maxOutputBytes: number
}

const ID_PATTERN = /^[a-z][a-z0-9-]*$/
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?$/i
const GITLAB_PATH_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/

/** Schema of one declared project. */
export const ProjectSpecSchema: z<RawProjectSpec> = z.object({
  id: z.string().pattern(ID_PATTERN).required(),
  label: z.string().min(1).required(),
  description: z.string().min(1),
  layer: z.string().min(1).required(),
  gitlabHost: z.string().pattern(HOST_PATTERN).required(),
  gitlabPath: z.string().pattern(GITLAB_PATH_PATTERN).required(),
  defaultBranch: z.string().min(1).required(),
  localPath: z.string().min(1).required(),
  model: z.string().min(1),
  dev: z.object({
    install: z.string().min(1),
    serve: z.string().min(1),
    test: z.string().min(1),
  }),
  contracts: z.object({
    kind: z.string().min(1).required(),
    paths: z.array(z.string().min(1)).min(1).required(),
  }),
  dependsOn: z.array(z.string().pattern(ID_PATTERN)).default([]),
})

/** Project-catalog service configuration schema. */
export const CatalogConfigSchema: z<CatalogConfig> = z.object({
  projects: z.array(ProjectSpecSchema).min(1).required(),
  checkoutRoot: z.string().min(1),
  gitlabTokenEnv: z.string().role('credential-ref').default('GITLAB_TOKEN'),
  gitCommand: z.string().min(1).default('git'),
  timeoutMs: z.number().step(1).default(300_000),
  graceMs: z.number().step(1).default(3_000),
  maxOutputBytes: z.number().step(1).default(65_536),
})

/**
 * Validate one Git branch or tag name accepted as an argv element.
 * @param branch - candidate branch name.
 * @param context - human-readable origin used in the failure message.
 */
export function assertBranchName(branch: string, context: string): void {
  if (branch.length === 0 || /\s/.test(branch) || branch.startsWith('-') || branch.startsWith('/')
    || branch.endsWith('/') || branch.includes('..') || branch.includes('//')) {
    throw new CatalogError(`${context} has an invalid branch name "${branch}"`, 'PROJECT_CATALOG_INVALID')
  }
}

/**
 * Resolve declared projects into branded, absolute-path, dependency-checked
 * records. Fails loud at load: duplicate ids, unknown dependencies, dependency
 * cycles, unresolvable local paths, and invalid branch names all throw
 * `PROJECT_CATALOG_INVALID` instead of being skipped.
 * @param raw - operator-declared projects.
 * @param checkoutRoot - base directory for relative `localPath` values.
 * @returns resolved projects ordered by declaration.
 */
export function resolveProjects(raw: readonly RawProjectSpec[], checkoutRoot: string | undefined): ResolvedProject[] {
  for (const spec of raw) {
    if (raw.filter(candidate => candidate.id === spec.id).length > 1) {
      throw new CatalogError(`project id "${spec.id}" is declared more than once`, 'PROJECT_CATALOG_INVALID')
    }
    for (const dependency of spec.dependsOn ?? []) {
      if (!raw.some(candidate => candidate.id === dependency)) {
        throw new CatalogError(`project "${spec.id}" depends on undeclared project "${dependency}"`, 'PROJECT_CATALOG_INVALID')
      }
    }
  }
  const projects = new Map<string, ResolvedProject>()
  for (const spec of raw) {
    projects.set(spec.id, {
      ...spec,
      id: brandString<ProjectId>(spec.id),
      localPath: resolveLocalPath(spec.localPath, checkoutRoot, spec.id),
      dependsOn: (spec.dependsOn ?? []).map(dependency => brandString<ProjectId>(dependency)),
    })
  }
  assertAcyclic(projects)
  return [...projects.values()]
}

function resolveLocalPath(localPath: string, checkoutRoot: string | undefined, id: string): string {
  const absolute = isAbsolute(localPath)
    ? localPath
    : checkoutRoot !== undefined ? resolve(checkoutRoot, localPath) : undefined
  if (absolute === undefined) {
    throw new CatalogError(
      `project "${id}" declares relative localPath "${localPath}" but no checkoutRoot is configured; `
        + 'declare an absolute path or set checkoutRoot',
      'PROJECT_CATALOG_INVALID',
    )
  }
  return absolute
}

function assertAcyclic(projects: ReadonlyMap<string, ResolvedProject>): void {
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []
  const visit = (id: string): void => {
    const mark = state.get(id)
    if (mark === 'done') return
    if (mark === 'visiting') {
      const cycle = [...stack.slice(stack.indexOf(id)), id].join(' -> ')
      throw new CatalogError(`project dependencies contain a cycle: ${cycle}`, 'PROJECT_CATALOG_INVALID')
    }
    state.set(id, 'visiting')
    stack.push(id)
    for (const dependency of projects.get(id)?.dependsOn ?? []) visit(dependency)
    stack.pop()
    state.set(id, 'done')
  }
  for (const id of projects.keys()) visit(id)
}
