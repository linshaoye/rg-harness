import { z } from 'zod'
import type { RemoteResult, TypertRemoteInfo, TypertRemoteMethod } from '@deepseek-ai/dsh-typert-protocol'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import type {
  ManagedProjectCommitResult, ManagedProjectPushResult, ManagedProjectSummary, ManagedProjectUpdateResult,
  SaveManagedProjectRequest,
} from './types.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespace$70726f6a656374436174616c6f67 {
    listManagedProjects: () => Promise<RemoteResult<ManagedProjectSummary[]>>
    saveManagedProject: (request: SaveManagedProjectRequest) => Promise<RemoteResult<ManagedProjectSummary>>
    deleteManagedProject: (id: string) => Promise<RemoteResult<ManagedProjectSummary[]>>
    updateManagedProject: (id: string) => Promise<RemoteResult<ManagedProjectUpdateResult>>
    commitManagedProject: (id: string, message: string) => Promise<RemoteResult<ManagedProjectCommitResult>>
    pushManagedProject: (id: string) => Promise<RemoteResult<ManagedProjectPushResult>>
  }
  interface TypertRemoteMap {
    'projectCatalog/listManagedProjects': () => Promise<RemoteResult<ManagedProjectSummary[]>>
    'projectCatalog/saveManagedProject': (request: SaveManagedProjectRequest) => Promise<RemoteResult<ManagedProjectSummary>>
    'projectCatalog/deleteManagedProject': (id: string) => Promise<RemoteResult<ManagedProjectSummary[]>>
    'projectCatalog/updateManagedProject': (id: string) => Promise<RemoteResult<ManagedProjectUpdateResult>>
    'projectCatalog/commitManagedProject': (id: string, message: string) => Promise<RemoteResult<ManagedProjectCommitResult>>
    'projectCatalog/pushManagedProject': (id: string) => Promise<RemoteResult<ManagedProjectPushResult>>
  }
  interface TypertRemoteNamespaceMap {
    projectCatalog: TypertRemoteNamespace$70726f6a656374436174616c6f67
  }
}

const summarySchema = () => z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  repositoryUrl: z.string(),
  localPath: z.string(),
  defaultBranch: z.string(),
  present: z.boolean(),
  source: z.enum(['declared', 'saved']),
})

const updateResultSchema = () => z.object({
  id: z.string(),
  branch: z.string(),
  commit: z.string(),
  created: z.boolean(),
  updated: z.boolean(),
})

const commitResultSchema = () => z.object({
  id: z.string(),
  branch: z.string(),
  commit: z.string(),
  committed: z.boolean(),
})

const pushResultSchema = () => z.object({ id: z.string(), branch: z.string(), commit: z.string() })

const idParameter = { name: 'id', mode: 'strict' as const, typeSymbol: 'string', create: () => z.string() }

const saveRequestSchema = () => z.object({
  id: z.string().optional(),
  name: z.string(),
  description: z.string().optional(),
  repositoryUrl: z.string(),
  localPath: z.string().optional(),
  defaultBranch: z.string().optional(),
  token: z.string().optional(),
})

/** Remote methods the generated client calls on this service, with their parameter and result schemas. */
export const TYPERT_REMOTE: TypertRemoteInfo<{
  readonly 'projectCatalog/listManagedProjects': TypertRemoteMethod<Record<string, never>, ManagedProjectSummary[]>
  readonly 'projectCatalog/saveManagedProject': TypertRemoteMethod<{ readonly request: SaveManagedProjectRequest }, ManagedProjectSummary>
  readonly 'projectCatalog/deleteManagedProject': TypertRemoteMethod<{ readonly id: string }, ManagedProjectSummary[]>
  readonly 'projectCatalog/updateManagedProject': TypertRemoteMethod<{ readonly id: string }, ManagedProjectUpdateResult>
  readonly 'projectCatalog/commitManagedProject': TypertRemoteMethod<{ readonly id: string; readonly message: string }, ManagedProjectCommitResult>
  readonly 'projectCatalog/pushManagedProject': TypertRemoteMethod<{ readonly id: string }, ManagedProjectPushResult>
}> = createTypertRemoteInfo({
  package: '@deepseek-ai/dsh-project-catalog',
  methods: {
    'projectCatalog/listManagedProjects': {
      service: 'projectCatalog',
      description: 'List runtime-managed GitLab projects configured from UI or seeded from declarations.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-project-catalog/types#ManagedProjectSummary[]', create: () => z.array(summarySchema()) },
    },
    'projectCatalog/saveManagedProject': {
      service: 'projectCatalog',
      description: 'Create or update one runtime-managed project.',
      invocation: { kind: 'direct' },
      parameters: [{ name: 'request', mode: 'strict', typeSymbol: '@deepseek-ai/dsh-project-catalog/types#SaveManagedProjectRequest', create: saveRequestSchema }],
      result: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-project-catalog/types#ManagedProjectSummary', create: summarySchema },
    },
    'projectCatalog/deleteManagedProject': {
      service: 'projectCatalog',
      description: 'Delete one managed project record, keeping its checkout on disk.',
      invocation: { kind: 'direct' },
      parameters: [idParameter],
      result: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-project-catalog/types#ManagedProjectSummary[]', create: () => z.array(summarySchema()) },
    },
    'projectCatalog/updateManagedProject': {
      service: 'projectCatalog',
      description: 'Clone one managed project when absent, otherwise fast-forward its current branch from origin.',
      invocation: { kind: 'direct' },
      parameters: [idParameter],
      result: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-project-catalog/types#ManagedProjectUpdateResult', create: updateResultSchema },
    },
    'projectCatalog/commitManagedProject': {
      service: 'projectCatalog',
      description: 'Commit every change in one managed project checkout.',
      invocation: { kind: 'direct' },
      parameters: [
        idParameter,
        { name: 'message', mode: 'strict', typeSymbol: 'string', create: () => z.string() },
      ],
      result: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-project-catalog/types#ManagedProjectCommitResult', create: commitResultSchema },
    },
    'projectCatalog/pushManagedProject': {
      service: 'projectCatalog',
      description: 'Push the current branch of one managed project to origin.',
      invocation: { kind: 'direct' },
      parameters: [idParameter],
      result: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-project-catalog/types#ManagedProjectPushResult', create: pushResultSchema },
    },
  },
} as unknown as never, z) as unknown as TypertRemoteInfo<{
  readonly 'projectCatalog/listManagedProjects': TypertRemoteMethod<Record<string, never>, ManagedProjectSummary[]>
  readonly 'projectCatalog/saveManagedProject': TypertRemoteMethod<{ readonly request: SaveManagedProjectRequest }, ManagedProjectSummary>
  readonly 'projectCatalog/deleteManagedProject': TypertRemoteMethod<{ readonly id: string }, ManagedProjectSummary[]>
  readonly 'projectCatalog/updateManagedProject': TypertRemoteMethod<{ readonly id: string }, ManagedProjectUpdateResult>
  readonly 'projectCatalog/commitManagedProject': TypertRemoteMethod<{ readonly id: string; readonly message: string }, ManagedProjectCommitResult>
  readonly 'projectCatalog/pushManagedProject': TypertRemoteMethod<{ readonly id: string }, ManagedProjectPushResult>
}>

export default TYPERT_REMOTE
