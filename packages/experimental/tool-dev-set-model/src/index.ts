/**
 * Model-selection tool for task-scoped and project-scoped development workflows.
 * @module @deepseek-ai/dsh-tool-dev-set-model
 */

import type { Context } from '@deepseek-ai/cordis'
import { ToolContextUnavailableError, defineTool } from '@deepseek-ai/dsh-tools'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolDevSetModelError } from './errors.ts'

export { ToolDevSetModelError, type ToolDevSetModelErrorCode } from './errors.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-dev-set-model'
/** Required services. */
export const inject = ['tools', 'llm', 'projectCatalog']

/** Runtime configuration for project-scope persistence. */
export interface Config {
  /** Settings namespace id of the project-catalog plugin entry. */
  projectCatalogSettingsNamespace?: string
}

interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: ReasoningEffortId
}

interface AgentLike {
  model: {
    current(): Readonly<ModelSelection> | undefined
    select(selection: Readonly<ModelSelection>): void
  }
  options: {
    provider?: string
  }
}

interface ProjectCatalogLike {
  get(id: string): ResolvedProject
  resolve(text: string): ResolvedProject | undefined
}

interface ResolvedProject {
  id: string
}

interface LlmLike {
  resolveCallConfig(
    config: { provider: string; model: string; reasoningEffort?: ReasoningEffortId },
    signal?: AbortSignal,
  ): Promise<{ provider: string; model: string; reasoningEffort?: ReasoningEffortId }>
}

interface SettingsOp {
  op: 'set' | 'unset'
  path: string[]
  value?: unknown
}

interface SettingsNamespaceView {
  ns: string
  value: unknown
  revision: number
}

interface SettingsLike {
  describe(): SettingsNamespaceView[]
  mutate(ns: string, ops: readonly SettingsOp[], expectedRevision?: number): Promise<void>
}

const OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      scope: { type: 'string', required: true },
      provider: { type: 'string', required: true },
      model: { type: 'string', required: true },
      reasoningEffort: { type: 'string' },
      projectId: { type: 'string' },
      persisted: { type: 'boolean', required: true },
      message: { type: 'string', required: true },
    },
  },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
} as const

/**
 * Register dev_set_model.
 * @param ctx - tool registry, llm runtime, and project catalog service.
 * @param config - optional runtime config.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const projectCatalog = projectCatalogOf(ctx)
  const llm = llmOf(ctx)
  const settingsNs = config.projectCatalogSettingsNamespace ?? 'project-catalog'

  ctx.tools.register(defineTool({
    name: 'dev_set_model',
    description: 'Set model route for current task or persist model route to one declared project in project-catalog settings.',
    parameters: {
      scope: { type: 'string', required: true, enum: ['task', 'project'], description: 'task changes the current agent selection; project writes project-catalog settings.' },
      model: { type: 'string', required: true, description: 'Model id, or provider/model when provider is omitted.' },
      provider: { type: 'string', description: 'Optional provider route. Omit only when model is provider/model.' },
      reasoning_effort: { type: 'string', description: 'Optional reasoning effort for task scope selection.' },
      project: { type: 'string', description: 'Project reference required for scope=project.' },
    },
    output: OUTPUT,
    execute: async (args, exec) => {
      const request = args as {
        scope: 'task' | 'project'
        model: string
        provider?: string
        reasoning_effort?: string
        project?: string
      }
      const scope = requiredScope(request.scope)
      const route = resolvedRoute(request.provider, request.model)
      const resolved = await llm.resolveCallConfig({
        provider: route.provider,
        model: route.model,
        ...request.reasoning_effort === undefined ? {} : { reasoningEffort: brandString<ReasoningEffortId>(requiredString(request.reasoning_effort, 'reasoning_effort')) },
      }, exec.signal)

      if (scope === 'task') {
        const agent = exec.agent as AgentLike | undefined
        if (agent === undefined) throw new ToolContextUnavailableError('dev_set_model scope=task requires a calling agent')
        agent.model.select({
          provider: resolved.provider,
          model: resolved.model,
          ...resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort },
        })
        return {
          scope,
          provider: resolved.provider,
          model: resolved.model,
          ...resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort },
          persisted: false,
          message: 'task model selection updated for subsequent steps',
        }
      }

      const project = resolveProject(projectCatalog, request.project)
      const settings = settingsOf(ctx)
      const namespace = settings.describe().find(entry => entry.ns === settingsNs)
      if (namespace === undefined) {
        throw new ToolDevSetModelError(
          `settings namespace "${settingsNs}" was not found; mount dsh-settings and use the matching project-catalog entry id`,
          'TOOL_DEV_SET_MODEL_SETTINGS_UNAVAILABLE',
        )
      }
      const projectIndex = projectIndexOf(namespace.value, project.id)
      const modelText = `${resolved.provider}/${resolved.model}`
      await settings.mutate(
        settingsNs,
        [{ op: 'set', path: ['projects', String(projectIndex), 'model'], value: modelText }],
        namespace.revision,
      )
      return {
        scope,
        provider: resolved.provider,
        model: resolved.model,
        ...resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort },
        projectId: project.id,
        persisted: true,
        message: 'project default model persisted to project-catalog settings',
      }
    },
    presentCall: args => ({ card: 'generic', title: 'dev_set_model', rawInput: args }),
  }))
}

function projectCatalogOf(ctx: Context): ProjectCatalogLike {
  return (ctx as Context & { projectCatalog: ProjectCatalogLike }).projectCatalog
}

function llmOf(ctx: Context): LlmLike {
  return (ctx as Context & { llm: LlmLike }).llm
}

function settingsOf(ctx: Context): SettingsLike {
  const settings = ctx.get('settings') as SettingsLike | undefined
  if (settings === undefined) {
    throw new ToolDevSetModelError(
      'dev_set_model scope=project requires the settings service',
      'TOOL_DEV_SET_MODEL_SETTINGS_UNAVAILABLE',
    )
  }
  return settings
}

function requiredScope(scope: unknown): 'task' | 'project' {
  if (scope === 'task' || scope === 'project') return scope
  throw new ToolDevSetModelError('scope must be either "task" or "project"', 'TOOL_DEV_SET_MODEL_INVALID')
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new ToolDevSetModelError(`${name} must be a string`, 'TOOL_DEV_SET_MODEL_INVALID')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new ToolDevSetModelError(`${name} must not be empty`, 'TOOL_DEV_SET_MODEL_INVALID')
  return trimmed
}

function resolvedRoute(providerInput: unknown, modelInput: unknown): { provider: string; model: string } {
  const modelText = requiredString(modelInput, 'model')
  const providerText = providerInput === undefined ? undefined : requiredString(providerInput, 'provider')
  if (providerText !== undefined) return { provider: providerText, model: modelText }
  const index = modelText.indexOf('/')
  if (index <= 0 || index === modelText.length - 1) {
    throw new ToolDevSetModelError(
      'provider is required unless model is in provider/model form',
      'TOOL_DEV_SET_MODEL_INVALID',
    )
  }
  return { provider: modelText.slice(0, index), model: modelText.slice(index + 1) }
}

function resolveProject(projectCatalog: ProjectCatalogLike, input: unknown): ResolvedProject {
  const text = requiredString(input, 'project')
  try {
    return projectCatalog.get(text)
  } catch {
    const resolved = projectCatalog.resolve(text)
    if (resolved !== undefined) return resolved
  }
  throw new ToolDevSetModelError(`no declared project matches "${text}"`, 'TOOL_DEV_SET_MODEL_INVALID')
}

function projectIndexOf(value: unknown, projectId: string): number {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolDevSetModelError('project-catalog settings value must be an object', 'TOOL_DEV_SET_MODEL_PROJECT_SETTINGS_INVALID')
  }
  const projects = (value as Record<string, unknown>).projects
  if (!Array.isArray(projects)) {
    throw new ToolDevSetModelError('project-catalog settings value must include a projects array', 'TOOL_DEV_SET_MODEL_PROJECT_SETTINGS_INVALID')
  }
  const index = projects.findIndex(project => (
    typeof project === 'object'
    && project !== null
    && !Array.isArray(project)
    && typeof (project as Record<string, unknown>).id === 'string'
    && (project as Record<string, unknown>).id === projectId
  ))
  if (index < 0) {
    throw new ToolDevSetModelError(
      `project "${projectId}" was not found in project-catalog settings`,
      'TOOL_DEV_SET_MODEL_PROJECT_SETTINGS_INVALID',
    )
  }
  return index
}

