import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools/src/contracts.ts'
import { ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import * as ToolDevSetModel from '../src/index.ts'
import { ToolDevSetModelError } from '../src/errors.ts'

interface Fixture {
  readonly tools: Record<string, ToolDefinition>
  readonly projectCatalog: FakeProjectCatalog
  readonly llm: FakeLlm
  readonly settings: FakeSettings
}

interface Project {
  id: string
  label: string
}

class FakeProjectCatalog {
  readonly projects: Project[] = [{ id: 'frontend', label: 'Frontend' }]

  get(id: string): Project {
    const project = this.projects.find(row => row.id === id)
    if (project === undefined) throw new Error(`unknown project "${id}"`)
    return project
  }

  resolve(text: string): Project | undefined {
    const needle = text.trim().toLowerCase()
    return this.projects.find(project => project.label.toLowerCase() === needle || project.id === needle)
  }
}

class FakeLlm {
  readonly requests: Array<{ provider: string; model: string; reasoningEffort?: ReasoningEffortId }> = []

  async resolveCallConfig(
    config: { provider: string; model: string; reasoningEffort?: ReasoningEffortId },
  ): Promise<{ provider: string; model: string; reasoningEffort?: ReasoningEffortId }> {
    this.requests.push(config)
    return config
  }
}

class FakeSettings {
  revision = 7
  value: unknown = { projects: [{ id: 'frontend' }] }
  lastMutation:
    | { ns: string; ops: readonly { op: 'set' | 'unset'; path: string[]; value?: unknown }[]; expectedRevision?: number }
    | undefined

  describe(): Array<{ ns: string; value: unknown; revision: number }> {
    return [{ ns: 'project-catalog', value: this.value, revision: this.revision }]
  }

  async mutate(
    ns: string,
    ops: readonly { op: 'set' | 'unset'; path: string[]; value?: unknown }[],
    expectedRevision?: number,
  ): Promise<void> {
    this.lastMutation = { ns, ops, ...expectedRevision === undefined ? {} : { expectedRevision } }
  }
}

function fixture(): Fixture {
  const tools: Record<string, ToolDefinition> = {}
  const projectCatalog = new FakeProjectCatalog()
  const llm = new FakeLlm()
  const settings = new FakeSettings()
  ToolDevSetModel.apply({
    tools: { register: (tool: ToolDefinition) => { tools[tool.name] = tool; return () => {} } },
    projectCatalog,
    llm,
    get: (name: string) => (name === 'settings' ? settings : undefined),
  } as unknown as Context)
  return { tools, projectCatalog, llm, settings }
}

async function run(
  definition: ToolDefinition,
  args: unknown,
  agent?: { model: { current: () => { provider: string; model: string } | undefined; select: (selection: unknown) => void }; options: { provider?: string } },
): Promise<unknown> {
  return await definition.execute(args as Record<string, unknown>, {
    callId: brandString<ToolCallId>('call-dev-set-model'),
    rootCallId: brandString<ToolCallId>('call-dev-set-model'),
    name: definition.name,
    arguments: args,
    signal: new AbortController().signal,
    token: Symbol('tool-dev-set-model') as ToolExecutionToken,
    deferContext: () => {},
    concludeTurn: () => {},
    ...agent === undefined ? {} : { agent: agent as NonNullable<ToolRunContext['agent']> },
  })
}

describe('tool-dev-set-model', () => {
  it('registers dev_set_model', () => {
    const { tools } = fixture()
    expect(Object.keys(tools)).toEqual(['dev_set_model'])
  })

  it('sets model for task scope', async () => {
    const data = fixture()
    let selected: unknown
    const result = await run(data.tools.dev_set_model!, {
      scope: 'task',
      provider: 'deepseek',
      model: 'deepseek-chat',
      reasoning_effort: 'high',
    }, {
      model: {
        current: () => ({ provider: 'deepseek', model: 'old-model' }),
        select: value => { selected = value },
      },
      options: { provider: 'deepseek' },
    })
    expect(selected).toEqual({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: brandString<ReasoningEffortId>('high') })
    expect(result).toEqual({
      scope: 'task',
      provider: 'deepseek',
      model: 'deepseek-chat',
      reasoningEffort: brandString<ReasoningEffortId>('high'),
      persisted: false,
      message: 'task model selection updated for subsequent steps',
    })
  })

  it('persists model for project scope', async () => {
    const data = fixture()
    const result = await run(data.tools.dev_set_model!, {
      scope: 'project',
      project: 'frontend',
      model: 'deepseek/deepseek-chat',
    })
    expect(data.settings.lastMutation).toEqual({
      ns: 'project-catalog',
      ops: [{ op: 'set', path: ['projects', '0', 'model'], value: 'deepseek/deepseek-chat' }],
      expectedRevision: 7,
    })
    expect(result).toEqual({
      scope: 'project',
      provider: 'deepseek',
      model: 'deepseek-chat',
      projectId: 'frontend',
      persisted: true,
      message: 'project default model persisted to project-catalog settings',
    })
  })

  it('rejects task scope without agent context', async () => {
    const data = fixture()
    await expect(run(data.tools.dev_set_model!, {
      scope: 'task',
      provider: 'deepseek',
      model: 'deepseek-chat',
    })).rejects.toThrow(ToolContextUnavailableError)
  })

  it('rejects project scope when settings layout is invalid', async () => {
    const data = fixture()
    data.settings.value = { projects: [] }
    await expect(run(data.tools.dev_set_model!, {
      scope: 'project',
      project: 'frontend',
      provider: 'deepseek',
      model: 'deepseek-chat',
    })).rejects.toThrow(ToolDevSetModelError)
  })
})

