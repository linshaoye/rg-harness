import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolExecutionToken } from '@deepseek-ai/dsh-tools/src/contracts.ts'
import { ToolDevOrchestratorError } from '../src/errors.ts'
import * as ToolDevOrchestrator from '../src/index.ts'

interface Fixture {
  readonly tools: Record<string, ToolDefinition>
  readonly orchestrator: FakeDevOrchestrator
}

class FakeDevOrchestrator {
  lastPlan:
    | { objective: string; projects?: string[] }
    | undefined
  lastRun:
    | {
      objective: string
      projects?: string[]
      branchByProject?: Record<string, string>
      dryRun?: boolean
      policy?: unknown
      frontendVerify?: unknown
    }
    | undefined

  plan(request: { objective: string; projects?: string[] }): unknown {
    this.lastPlan = request
    return [{ stage: 0, projects: ['frontend'] }]
  }

  async run(
    request: {
      objective: string
      projects?: string[]
      branchByProject?: Record<string, string>
      dryRun?: boolean
      policy?: unknown
      frontendVerify?: unknown
    },
  ): Promise<unknown> {
    this.lastRun = request
    return {
      objective: request.objective,
      dryRun: request.dryRun ?? false,
      stages: [{ stage: 0, projects: ['frontend'] }],
      results: [{ projectId: 'frontend', status: 'done' }],
    }
  }
}

function fixture(): Fixture {
  const tools: Record<string, ToolDefinition> = {}
  const orchestrator = new FakeDevOrchestrator()
  ToolDevOrchestrator.apply({
    tools: { register: (tool: ToolDefinition) => { tools[tool.name] = tool; return () => {} } },
    devOrchestrator: orchestrator,
  } as unknown as Context)
  return { tools, orchestrator }
}

async function run(definition: ToolDefinition, args: unknown): Promise<unknown> {
  const raw = await definition.execute(args as Record<string, unknown>, {
    callId: brandString<ToolCallId>('call-dev-orchestrator'),
    rootCallId: brandString<ToolCallId>('call-dev-orchestrator'),
    name: definition.name,
    arguments: args,
    signal: new AbortController().signal,
    token: Symbol('tool-dev-orchestrator') as ToolExecutionToken,
    deferContext: () => {},
    concludeTurn: () => {},
  })
  return JSON.parse(raw as string) as unknown
}

describe('tool-dev-orchestrator', () => {
  it('registers dev_plan and dev_run tools', () => {
    const { tools } = fixture()
    expect(Object.keys(tools).sort()).toEqual(['dev_plan', 'dev_run'])
  })

  it('plans orchestration stages', async () => {
    const data = fixture()
    const result = await run(data.tools.dev_plan!, {
      objective: 'Implement user detail page',
      projects: ['frontend'],
    })
    expect(data.orchestrator.lastPlan).toEqual({ objective: 'Implement user detail page', projects: ['frontend'] })
    expect(result).toEqual({
      objective: 'Implement user detail page',
      stages: [{ stage: 0, projects: ['frontend'] }],
    })
  })

  it('runs orchestration with branch overrides and frontend verification', async () => {
    const data = fixture()
    await run(data.tools.dev_run!, {
      objective: 'Implement user detail page',
      projects: ['frontend'],
      branches: [{ project: 'frontend', branch: 'feature/user-detail' }],
      dryRun: false,
      policy: {
        approvalRequired: true,
        approvalGranted: true,
        approvalRef: 'SEC-123',
        allowProjects: ['frontend'],
        idempotencyKey: 'job-123',
        maxRunMs: 120000,
      },
      frontendVerify: {
        project: 'frontend',
        url: 'http://127.0.0.1:5173/healthz',
        repairCommands: ['pnpm run lint:fix'],
        maxRepairRounds: 1,
        screenshot: {
          command: 'capture ok',
          outputPath: 'artifacts/frontend.png',
        },
      },
    })
    expect(data.orchestrator.lastRun).toEqual({
      objective: 'Implement user detail page',
      projects: ['frontend'],
      branchByProject: { frontend: 'feature/user-detail' },
      dryRun: false,
      policy: {
        approvalRequired: true,
        approvalGranted: true,
        approvalRef: 'SEC-123',
        allowProjects: ['frontend'],
        idempotencyKey: 'job-123',
        maxRunMs: 120000,
      },
      frontendVerify: {
        project: 'frontend',
        url: 'http://127.0.0.1:5173/healthz',
        repairCommands: ['pnpm run lint:fix'],
        maxRepairRounds: 1,
        screenshot: {
          command: 'capture ok',
          outputPath: 'artifacts/frontend.png',
        },
      },
    })
  })

  it('rejects invalid objective and frontend verification shape', async () => {
    const data = fixture()
    await expect(run(data.tools.dev_plan!, { objective: '   '     })).rejects.toThrow(ToolDevOrchestratorError)
    await expect(run(data.tools.dev_run!, {
      objective: 'x',
      frontendVerify: { project: 'frontend', url: 'http://x', repairCommands: [] },
    })).rejects.toThrow(ToolDevOrchestratorError)
    await expect(run(data.tools.dev_run!, {
      objective: 'x',
      policy: { approvalRequired: 'yes' },
    })).rejects.toThrow('invalid arguments')
    await expect(run(data.tools.dev_run!, {
      objective: 'x',
      policy: { maxRunMs: 0 },
    })).rejects.toThrow(ToolDevOrchestratorError)
  })
})

