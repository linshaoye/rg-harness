/**
 * Model-facing tools over `ctx.projectCatalog`.
 *
 * @module @deepseek-ai/dsh-tool-project-catalog
 */

import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { CatalogError } from '@deepseek-ai/dsh-project-catalog/src/errors.ts'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { CheckoutInfo, CheckoutStatus, ManagedProjectSummary, ProjectId, ProjectSummary, ResolvedProject } from '@deepseek-ai/dsh-project-catalog'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-project-catalog'

/** Required services. */
export const inject = ['tools', 'projectCatalog']

const TEXT_OUTPUT = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

interface ProjectCatalogLike {
  list(): ProjectSummary[]
  listManagedProjects(): ManagedProjectSummary[]
  get(id: string): ResolvedProject
  resolve(text: string): ResolvedProject | undefined
  ensureCheckout(id: ProjectId, options?: { branch?: string }, signal?: AbortSignal): Promise<CheckoutInfo>
  refresh(id: ProjectId, signal?: AbortSignal): Promise<CheckoutStatus>
  status(id: ProjectId, signal?: AbortSignal): Promise<CheckoutStatus>
}

/**
 * Register project catalog tools.
 * @param ctx - tool registry and project catalog service.
 */
export function apply(ctx: Context): void {
  const projectCatalog = projectCatalogOf(ctx)
  ctx.tools.register(defineTool({
    name: 'gitlab_project_list',
    description: 'List managed GitLab projects with optional combined filters. Returns project name, description, and project URL.',
    parameters: {
      name: { type: 'string', description: 'Optional name keyword filter (matches project label).' },
      description: { type: 'string', description: 'Optional description keyword filter.' },
      projectUrl: { type: 'string', description: 'Optional project URL keyword filter (for example gitlab.example.com/group/repo).' },
      query: { type: 'string', description: 'Optional keyword matched against name, description, and URL.' },
      present: { type: 'boolean', description: 'Optional checkout presence filter. true keeps only existing local checkouts.' },
      limit: { type: 'integer', description: 'Maximum returned projects. Defaults to 50.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async args => {
      const { name, description, projectUrl, query, present, limit } = args as {
        name?: string
        description?: string
        projectUrl?: string
        query?: string
        present?: boolean
        limit?: number
      }
      const cap = normalizeQueryLimit(limit)
      const nameNeedle = normalizeNeedle(name)
      const descriptionNeedle = normalizeNeedle(description)
      const projectUrlNeedle = normalizeNeedle(projectUrl)
      const queryNeedle = normalizeNeedle(query)
      const projects = projectCatalog.listManagedProjects()
        .filter(project => present === undefined || project.present === present)
        .filter(project => matchNeedle(project.name, nameNeedle))
        .filter(project => matchNeedle(project.description ?? '', descriptionNeedle))
        .filter(project => matchNeedle(project.repositoryUrl, projectUrlNeedle))
        .filter(project => (
          queryNeedle === undefined
          || matchNeedle(project.name, queryNeedle)
          || matchNeedle(project.description ?? '', queryNeedle)
          || matchNeedle(project.repositoryUrl, queryNeedle)
        ))
        .slice(0, cap)
        .map(project => ({
          name: project.name,
          description: project.description ?? '',
          projectUrl: project.repositoryUrl,
        }))
      return JSON.stringify({ projects })
    },
    presentCall: args => ({ card: 'generic', title: 'gitlab_project_list', rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'project_list',
    description: 'List declared projects with layer, default branch, GitLab path, local path, model, and checkout presence.',
    parameters: {
      layer: { type: 'string', description: 'Optional exact layer filter, such as frontend or backend.' },
      present: { type: 'boolean', description: 'Optional checkout presence filter. true keeps only existing checkouts.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async args => {
      const { layer, present } = args as { layer?: string; present?: boolean }
      const projects = projectCatalog.list().filter(project =>
        (layer === undefined || project.layer === layer)
        && (present === undefined || project.present === present),
      )
      return JSON.stringify({ projects })
    },
    presentCall: args => ({ card: 'generic', title: 'project_list', rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'project_resolve',
    description: 'Resolve one free-text project reference to a single declared project.',
    parameters: {
      project: { type: 'string', required: true, description: 'Project id, label, GitLab path, short repo name, or checkout path.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async args => JSON.stringify({ project: toProjectSummary(resolveProject(projectCatalog, (args as { project: string }).project)) }),
    presentCall: args => ({ card: 'generic', title: 'project_resolve', rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'project_search',
    description: 'Search declared projects by keyword and return ranked matches.',
    parameters: {
      query: { type: 'string', required: true, description: 'Keyword searched across id, label, layer, GitLab path, and checkout path.' },
      limit: { type: 'integer', description: 'Maximum returned matches. Defaults to 10.' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async args => {
      const { query, limit } = args as { query: string; limit?: number }
      const needle = query.trim().toLowerCase()
      if (needle.length === 0) throw new CatalogError('project_search query must not be empty', 'PROJECT_CATALOG_INVALID')
      const cap = normalizeLimit(limit)
      const scored = projectCatalog.list()
        .map(project => ({ project, score: score(project, needle) }))
        .filter(row => row.score > 0)
        .sort((a, b) => b.score - a.score || compareId(a.project.id, b.project.id))
      return JSON.stringify({ query, matches: scored.slice(0, cap).map(({ project, score }) => ({ score, ...project })) })
    },
    presentCall: args => ({ card: 'generic', title: 'project_search', rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'project_checkout',
    description: 'Ensure one project checkout exists, fetch origin, and enter a branch.',
    parameters: {
      project: { type: 'string', required: true, description: 'Project reference resolved by project_resolve rules.' },
      branch: { type: 'string', description: 'Target branch. Defaults to the project default branch.' },
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      const { project: ref, branch } = args as { project: string; branch?: string }
      const project = resolveProject(projectCatalog, ref)
      const checkout = await projectCatalog.ensureCheckout(
        project.id,
        branch === undefined ? {} : { branch },
        exec.signal,
      )
      return JSON.stringify({
        project: toProjectSummary(project),
        checkout,
      })
    },
    presentCall: args => ({ card: 'generic', title: 'project_checkout', rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'project_info',
    description: 'Read one declared project with optional checkout status refresh.',
    parameters: {
      project: { type: 'string', required: true, description: 'Project reference resolved by project_resolve rules.' },
      refresh: { type: 'boolean', description: 'When true and checkout exists, fetch before reporting branch and commit.' },
    },
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      const { project: ref, refresh } = args as { project: string; refresh?: boolean }
      const project = resolveProject(projectCatalog, ref)
      const summary = projectCatalog.list().find(candidate => candidate.id === project.id)
        ?? { ...toProjectSummary(project), present: false }
      const status = summary.present
        ? (refresh === true
          ? await projectCatalog.refresh(project.id, exec.signal)
          : await projectCatalog.status(project.id, exec.signal))
        : undefined
      return JSON.stringify({
        project: {
          ...project,
          present: summary.present,
        },
        status,
      })
    },
    presentCall: args => ({ card: 'generic', title: 'project_info', rawInput: args }),
  }))
}

function projectCatalogOf(ctx: Context): ProjectCatalogLike {
  return (ctx as Context & { projectCatalog: ProjectCatalogLike }).projectCatalog
}

function resolveProject(projectCatalog: ProjectCatalogLike, input: string): ResolvedProject {
  const trimmed = input.trim()
  if (trimmed.length === 0) throw new CatalogError('project reference must not be empty', 'PROJECT_CATALOG_INVALID')
  try {
    return projectCatalog.get(trimmed)
  } catch (error) {
    if (!(error instanceof CatalogError) || error.code !== 'PROJECT_NOT_FOUND') throw error
  }
  const resolved = projectCatalog.resolve(trimmed)
  if (resolved === undefined) {
    throw new CatalogError(`no declared project matches "${trimmed}"`, 'PROJECT_NOT_FOUND')
  }
  return resolved
}

function toProjectSummary(project: ResolvedProject): Omit<ProjectSummary, 'present'> {
  const { id, label, description, layer, gitlabHost, gitlabPath, defaultBranch, localPath, model } = project
  return {
    id,
    label,
    ...description === undefined ? {} : { description },
    layer,
    gitlabPath,
    repositoryUrl: `https://${gitlabHost}/${gitlabPath}.git`,
    defaultBranch,
    localPath,
    ...model === undefined ? {} : { model },
  }
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return 10
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new CatalogError('project_search limit must be an integer between 1 and 100', 'PROJECT_CATALOG_INVALID')
  }
  return limit
}

function normalizeQueryLimit(limit: number | undefined): number {
  if (limit === undefined) return 50
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new CatalogError('gitlab_project_list limit must be an integer between 1 and 500', 'PROJECT_CATALOG_INVALID')
  }
  return limit
}

function normalizeNeedle(input: string | undefined): string | undefined {
  const value = input?.trim().toLowerCase()
  return value === undefined || value.length === 0 ? undefined : value
}

function matchNeedle(text: string, needle: string | undefined): boolean {
  return needle === undefined || text.toLowerCase().includes(needle)
}

function score(project: ProjectSummary, query: string): number {
  if (project.id === query) return 500
  let value = 0
  if (project.label.toLowerCase() === query) value = Math.max(value, 450)
  if (project.description?.toLowerCase() === query) value = Math.max(value, 440)
  if (project.gitlabPath.toLowerCase() === query) value = Math.max(value, 430)
  if (project.repositoryUrl.toLowerCase() === query) value = Math.max(value, 420)
  if (project.layer.toLowerCase() === query) value = Math.max(value, 380)
  if (basename(project.localPath).toLowerCase() === query) value = Math.max(value, 360)
  const contains = (text: string, weight: number): void => {
    if (text.toLowerCase().includes(query)) value = Math.max(value, weight)
  }
  contains(project.label, 320)
  if (project.description !== undefined) contains(project.description, 310)
  contains(project.gitlabPath, 300)
  contains(project.repositoryUrl, 290)
  contains(project.layer, 260)
  contains(project.localPath, 220)
  contains(project.id, 200)
  return value
}

function compareId(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

