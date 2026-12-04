/**
 * Model-facing draft merge request writes over project-catalog and gitlab-client.
 * @module @deepseek-ai/dsh-tool-forge-writes
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ToolForgeWritesError } from './errors.ts'

export { ToolForgeWritesError, type ToolForgeWritesErrorCode } from './errors.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-forge-writes'
/** Required services. */
export const inject = ['tools', 'projectCatalog', 'gitlabClient']

const CREATE_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      projectId: { type: 'string', required: true },
      iid: { type: 'integer', required: true },
      url: { type: 'string', required: true },
      state: { type: 'string', required: true },
      draft: { type: 'boolean', required: true },
      title: { type: 'string', required: true },
      sourceBranch: { type: 'string', required: true },
      targetBranch: { type: 'string', required: true },
    },
  },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const

const COMMENT_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      projectId: { type: 'string', required: true },
      iid: { type: 'integer', required: true },
      noteId: { type: 'integer', required: true },
      url: { type: 'string' },
      body: { type: 'string', required: true },
      createdAt: { type: 'string', required: true },
    },
  },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const

const STATUS_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      projectId: { type: 'string', required: true },
      iid: { type: 'integer', required: true },
      url: { type: 'string', required: true },
      state: { type: 'string', required: true },
      draft: { type: 'boolean', required: true },
      title: { type: 'string', required: true },
      sourceBranch: { type: 'string', required: true },
      targetBranch: { type: 'string', required: true },
      headSha: { type: 'string' },
      mergeStatus: { type: 'string' },
    },
  },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const

interface ProjectCatalogLike {
  get(id: string): ResolvedProject
  resolve(text: string): ResolvedProject | undefined
}

type ProjectId = string

interface ResolvedProject {
  id: ProjectId
  gitlabHost: string
  gitlabPath: string
  defaultBranch: string
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

interface GitLabRestRequest {
  host: string
  path: string
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: JsonValue
}

interface GitLabClientLike {
  rest<T extends JsonValue = JsonValue>(request: GitLabRestRequest, signal?: AbortSignal): Promise<T>
}

/**
 * Register draft merge request write tools.
 * @param ctx - tool registry, project catalog, and gitlab client services.
 */
export function apply(ctx: Context): void {
  const projectCatalog = projectCatalogOf(ctx)
  const gitlab = gitlabClientOf(ctx)

  ctx.tools.register(defineTool({
    name: 'mr_create',
    description: 'Create a draft merge request for one declared project branch. This tool never merges or marks ready.',
    parameters: {
      project: { type: 'string', required: true, description: 'Project reference resolved by project catalog rules.' },
      sourceBranch: { type: 'string', required: true, description: 'Source branch to merge from.' },
      targetBranch: { type: 'string', description: 'Target branch. Defaults to project defaultBranch.' },
      title: { type: 'string', required: true, description: 'Merge request title. The tool enforces Draft prefix.' },
      description: { type: 'string', description: 'Optional Markdown description.' },
      removeSourceBranch: { type: 'boolean', description: 'Whether GitLab should remove source branch after merge.' },
    },
    output: CREATE_OUTPUT,
    execute: async (args, exec) => {
      const request = args as {
        project: string
        sourceBranch: string
        targetBranch?: string
        title: string
        description?: string
        removeSourceBranch?: boolean
      }
      const project = resolveProject(projectCatalog, request.project)
      const sourceBranch = requiredString(request.sourceBranch, 'sourceBranch')
      const targetBranch = optionalString(request.targetBranch, 'targetBranch') ?? project.defaultBranch
      const title = normalizeDraftTitle(requiredString(request.title, 'title'))
      const path = mergeRequestCollectionPath(project)
      const body: Record<string, JsonValue> = {
        source_branch: sourceBranch,
        target_branch: targetBranch,
        title,
        draft: true,
      }
      if (request.description !== undefined) body.description = requiredString(request.description, 'description')
      if (request.removeSourceBranch !== undefined) body.remove_source_branch = request.removeSourceBranch
      const response = await gitlab.rest({
        host: project.gitlabHost,
        path,
        method: 'POST',
        body,
      }, exec.signal)
      return createdResponse(project.id, response)
    },
    presentCall: args => ({ card: 'generic', title: 'mr_create', rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'mr_comment',
    description: 'Add one Markdown comment to a merge request conversation in a declared project.',
    parameters: {
      project: { type: 'string', required: true, description: 'Project reference resolved by project catalog rules.' },
      mrIid: { type: 'integer', required: true, description: 'Merge request iid in that project.' },
      body: { type: 'string', required: true, description: 'Markdown comment body.' },
    },
    output: COMMENT_OUTPUT,
    execute: async (args, exec) => {
      const request = args as { project: string; mrIid: number; body: string }
      const project = resolveProject(projectCatalog, request.project)
      const iid = requiredIid(request.mrIid)
      const body = requiredString(request.body, 'body')
      const response = await gitlab.rest({
        host: project.gitlabHost,
        path: `${mergeRequestPath(project, iid)}/notes`,
        method: 'POST',
        body: { body },
      }, exec.signal)
      return commentedResponse(project.id, iid, response)
    },
    presentCall: args => ({ card: 'generic', title: 'mr_comment', rawInput: args }),
  }))

  ctx.tools.register(defineTool({
    name: 'mr_status',
    description: 'Read one merge request status from GitLab for a declared project.',
    parameters: {
      project: { type: 'string', required: true, description: 'Project reference resolved by project catalog rules.' },
      mrIid: { type: 'integer', required: true, description: 'Merge request iid in that project.' },
    },
    output: STATUS_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const request = args as { project: string; mrIid: number }
      const project = resolveProject(projectCatalog, request.project)
      const iid = requiredIid(request.mrIid)
      const response = await gitlab.rest({
        host: project.gitlabHost,
        path: mergeRequestPath(project, iid),
      }, exec.signal)
      return statusResponse(project.id, iid, response)
    },
    presentCall: args => ({ card: 'generic', title: 'mr_status', rawInput: args }),
  }))
}

function projectCatalogOf(ctx: Context): ProjectCatalogLike {
  return (ctx as Context & { projectCatalog: ProjectCatalogLike }).projectCatalog
}

function gitlabClientOf(ctx: Context): GitLabClientLike {
  return (ctx as Context & { gitlabClient: GitLabClientLike }).gitlabClient
}

function resolveProject(projectCatalog: ProjectCatalogLike, input: string): ResolvedProject {
  const trimmed = input.trim()
  if (trimmed.length === 0) throw new ToolForgeWritesError('project reference must not be empty', 'TOOL_FORGE_WRITES_INVALID')
  let directError: unknown
  try {
    return projectCatalog.get(trimmed)
  } catch (error) {
    directError = error
  }
  const resolved = projectCatalog.resolve(trimmed)
  if (resolved === undefined) {
    if (directError instanceof Error) throw directError
    throw new ToolForgeWritesError(`no declared project matches "${trimmed}"`, 'TOOL_FORGE_WRITES_INVALID')
  }
  return resolved
}

function mergeRequestCollectionPath(project: ResolvedProject): string {
  return `projects/${encodeURIComponent(project.gitlabPath)}/merge_requests`
}

function mergeRequestPath(project: ResolvedProject, iid: number): string {
  return `${mergeRequestCollectionPath(project)}/${iid}`
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new ToolForgeWritesError(`${name} must be a string`, 'TOOL_FORGE_WRITES_INVALID')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new ToolForgeWritesError(`${name} must not be empty`, 'TOOL_FORGE_WRITES_INVALID')
  return trimmed
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  return requiredString(value, name)
}

function requiredIid(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ToolForgeWritesError('mrIid must be a positive integer', 'TOOL_FORGE_WRITES_INVALID')
  }
  return value
}

function normalizeDraftTitle(title: string): string {
  return /^(draft|wip)\s*:/i.test(title) ? title : `Draft: ${title}`
}

function createdResponse(projectId: ProjectId, value: JsonValue): {
  projectId: ProjectId
  iid: number
  url: string
  state: string
  draft: boolean
  title: string
  sourceBranch: string
  targetBranch: string
} {
  const object = requiredObject(value, 'mr_create response')
  return {
    projectId,
    iid: requiredNumberField(object, 'iid'),
    url: requiredStringField(object, 'web_url'),
    state: requiredStringField(object, 'state'),
    draft: requiredBooleanField(object, 'draft'),
    title: requiredStringField(object, 'title'),
    sourceBranch: requiredStringField(object, 'source_branch'),
    targetBranch: requiredStringField(object, 'target_branch'),
  }
}

function commentedResponse(projectId: ProjectId, iid: number, value: JsonValue): {
  projectId: ProjectId
  iid: number
  noteId: number
  url?: string
  body: string
  createdAt: string
} {
  const object = requiredObject(value, 'mr_comment response')
  const url = optionalStringField(object, 'url')
  return {
    projectId,
    iid,
    noteId: requiredNumberField(object, 'id'),
    ...url === undefined ? {} : { url },
    body: requiredStringField(object, 'body'),
    createdAt: requiredStringField(object, 'created_at'),
  }
}

function statusResponse(projectId: ProjectId, iid: number, value: JsonValue): {
  projectId: ProjectId
  iid: number
  url: string
  state: string
  draft: boolean
  title: string
  sourceBranch: string
  targetBranch: string
  headSha?: string
  mergeStatus?: string
} {
  const object = requiredObject(value, 'mr_status response')
  const headSha = optionalStringField(object, 'sha')
  const mergeStatus = optionalStringField(object, 'detailed_merge_status') ?? optionalStringField(object, 'merge_status')
  return {
    projectId,
    iid,
    url: requiredStringField(object, 'web_url'),
    state: requiredStringField(object, 'state'),
    draft: requiredBooleanField(object, 'draft'),
    title: requiredStringField(object, 'title'),
    sourceBranch: requiredStringField(object, 'source_branch'),
    targetBranch: requiredStringField(object, 'target_branch'),
    ...headSha === undefined ? {} : { headSha },
    ...mergeStatus === undefined ? {} : { mergeStatus },
  }
}

function requiredObject(value: JsonValue, context: string): Record<string, JsonValue> {
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    throw new ToolForgeWritesError(`${context} must be a JSON object`, 'TOOL_FORGE_WRITES_RESPONSE_INVALID')
  }
  return value as Record<string, JsonValue>
}

function requiredStringField(object: Record<string, JsonValue>, key: string): string {
  const value = object[key]
  if (typeof value !== 'string') {
    throw new ToolForgeWritesError(`response field "${key}" must be a string`, 'TOOL_FORGE_WRITES_RESPONSE_INVALID')
  }
  return value
}

function optionalStringField(object: Record<string, JsonValue>, key: string): string | undefined {
  const value = object[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new ToolForgeWritesError(`response field "${key}" must be a string when present`, 'TOOL_FORGE_WRITES_RESPONSE_INVALID')
  }
  return value
}

function requiredNumberField(object: Record<string, JsonValue>, key: string): number {
  const value = object[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ToolForgeWritesError(`response field "${key}" must be a positive integer`, 'TOOL_FORGE_WRITES_RESPONSE_INVALID')
  }
  return value
}

function requiredBooleanField(object: Record<string, JsonValue>, key: string): boolean {
  const value = object[key]
  if (typeof value !== 'boolean') {
    throw new ToolForgeWritesError(`response field "${key}" must be a boolean`, 'TOOL_FORGE_WRITES_RESPONSE_INVALID')
  }
  return value
}

