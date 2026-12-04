/**
 * Public types of the contract index service.
 * @module @deepseek-ai/dsh-contract-index/types
 */

import type { ProjectId } from '@deepseek-ai/dsh-project-catalog'

/** One indexed contract entry. */
export interface ContractEntry {
  /** Stable entry key inside one project index. */
  id: string
  /** Indexed project id. */
  projectId: ProjectId
  /** Source scanner kind from project config. */
  scanner: string
  /** Contract family. */
  kind: 'http' | 'dubbo'
  /** Operation identifier for routing and lookups. */
  operation: string
  /** Source file relative to the project root. */
  file: string
  /** One-based source line where this contract was discovered. */
  line: number
  /** Scanner-discovered or override-provided contract. */
  origin: 'scan' | 'override'
  /** HTTP method when kind is http. */
  method?: string
  /** HTTP path when kind is http. */
  path?: string
  /** Dubbo interface when kind is dubbo. */
  service?: string
  /** Dubbo method when kind is dubbo. */
  serviceMethod?: string
  /** Optional Dubbo group. */
  group?: string
  /** Optional Dubbo version. */
  version?: string
}

/** Override operation in `dsh-contracts.yaml`. */
export interface ContractOverride {
  /** Add or remove. */
  action: 'add' | 'remove'
  /** Contract payload. */
  contract: Omit<ContractEntry, 'id' | 'projectId' | 'scanner' | 'origin'>
}

/** Result of one project index build. */
export interface ProjectContractIndex {
  projectId: ProjectId
  scanner: string
  generatedAt: string
  contracts: ContractEntry[]
  warnings: string[]
}

