/**
 * Vocabulary of the project-catalog service: operator-declared GitLab project
 * specs, resolved records, summaries, and checkout facts.
 * @module @deepseek-ai/dsh-project-catalog/types
 */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Nominal identifier of one cataloged project, from the `id` config field. */
export type ProjectId = Branded<'ProjectId'>

/** Operator-declared development commands for one project. */
export interface ProjectDevCommands {
  /** Dependency installation command, e.g. `pnpm install`. */
  install?: string
  /** Dev-server command, e.g. `pnpm dev --port {port}`. */
  serve?: string
  /** Test command, e.g. `pnpm test`. */
  test?: string
}

/** Declared contract sources that a contract index scans for this project. */
export interface ProjectContracts {
  /** Source grammar, e.g. `spring-rest`, `dubbo-annotation`, `openapi-client`. */
  kind: string
  /** Repository-relative globs that hold the contract declarations. */
  paths: string[]
}

/** Operator-declared project, before catalog resolution. */
export interface RawProjectSpec {
  /** Stable lower-case identifier used by lookups and tools. */
  id: string
  /** Human-readable display name. */
  label: string
  /** Short project description shown in listings and tools. */
  description?: string
  /** Free-form architecture layer, e.g. `frontend`, `backend`, `data`. */
  layer: string
  /** GitLab host name, optionally with a port. */
  gitlabHost: string
  /** GitLab project path `<namespace>/<project>`. */
  gitlabPath: string
  /** Branch a fresh checkout and task baselines start from. */
  defaultBranch: string
  /** Absolute local checkout path, or relative to `checkoutRoot`. */
  localPath: string
  /** Default model selection for work delegated to this project. */
  model?: string
  /** Development commands used by orchestration consumers. */
  dev?: ProjectDevCommands
  /** Contract sources scanned by the contract index. */
  contracts?: ProjectContracts
  /** Identifiers of projects this one depends on. */
  dependsOn?: string[]
}

/** Resolved project: branded id, absolute local path, checked dependencies. */
export interface ResolvedProject extends Omit<RawProjectSpec, 'id' | 'localPath' | 'dependsOn'> {
  id: ProjectId
  localPath: string
  dependsOn: ProjectId[]
}

/** Row of `projectCatalog.list()`. */
export interface ProjectSummary {
  id: ProjectId
  /** Display name of the project. */
  label: string
  /** Optional project description. */
  description?: string
  layer: string
  gitlabPath: string
  /** Full clone URL `<https://host/path.git>`. */
  repositoryUrl: string
  defaultBranch: string
  localPath: string
  model?: string
  /** Whether a local checkout currently exists. */
  present: boolean
}

/** Current checkout facts of one project. */
export interface CheckoutStatus {
  id: ProjectId
  localPath: string
  branch: string
  /** Abbreviated HEAD commit. */
  commit: string
}

/** Result of `ensureCheckout`. */
export interface CheckoutInfo extends CheckoutStatus {
  /** Whether this call created the checkout by cloning. */
  created: boolean
}

/** Options of `ensureCheckout`. */
export interface EnsureCheckoutOptions {
  /** Branch to enter; defaults to the project's `defaultBranch`. */
  branch?: string
}

/** Project configured at runtime from the management UI. */
export interface ManagedProject {
  /** Stable runtime identifier. */
  id: string
  /** Display name shown in the management list and tools. */
  name: string
  /** Optional project description. */
  description?: string
  /** Full clone URL, for example `<https://gitlab.example.com/group/repo.git>`. */
  repositoryUrl: string
  /** Local checkout path. */
  localPath: string
  /** Default branch used by pull actions. */
  defaultBranch: string
  /** Credential reference storing the access token. */
  tokenRef: string
}

/** Where one managed-project row came from. */
export type ManagedProjectSource =
  /** Declared in the profile configuration; the configuration stays its owner. */
  | 'declared'
  /** Saved from the management UI and restored from durable storage. */
  | 'saved'

/** Public row returned to UI and tools for one managed project. */
export interface ManagedProjectSummary {
  id: string
  name: string
  description?: string
  repositoryUrl: string
  localPath: string
  defaultBranch: string
  present: boolean
  /** Whether the profile configuration declares this project or the UI saved it. */
  source: ManagedProjectSource
}

/** Result of `updateManagedProject`. */
export interface ManagedProjectUpdateResult {
  id: string
  /** Branch the checkout is on after the update. */
  branch: string
  /** Abbreviated HEAD commit after the update. */
  commit: string
  /** Whether this call created the checkout by cloning. */
  created: boolean
  /** Whether HEAD moved; `false` when the checkout already matched the remote branch. */
  updated: boolean
}

/** Result of `commitManagedProject`. */
export interface ManagedProjectCommitResult {
  id: string
  branch: string
  /** Abbreviated HEAD commit after the attempt. */
  commit: string
  /** Whether this call created a commit; `false` when the working tree had no changes. */
  committed: boolean
}

/** Result of `pushManagedProject`. */
export interface ManagedProjectPushResult {
  id: string
  branch: string
  /** Abbreviated commit sent to `origin`. */
  commit: string
}

/** Request payload when the management UI saves a project. */
export interface SaveManagedProjectRequest {
  /** Existing id to update; omit to create a new project. */
  id?: string
  name: string
  description?: string
  repositoryUrl: string
  /** Optional local path; defaults to `checkoutRoot/<repo-name>` when omitted. */
  localPath?: string
  /** Optional branch; defaults to `main`. */
  defaultBranch?: string
  /** New token value; required when creating a project. */
  token?: string
}
