/**
 * Failure classes of the contract index service.
 * @module @deepseek-ai/dsh-contract-index/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-routable failure classes of the contract index service. */
export type ContractIndexErrorCode =
  | 'CONTRACT_INDEX_INVALID'
  | 'CONTRACT_INDEX_PROJECT_NOT_FOUND'
  | 'CONTRACT_INDEX_SCAN_FAILED'
  | 'CONTRACT_INDEX_UNSUPPORTED_SCANNER'

/** Typed failure of the contract index service; route on `code`, never on `message`. */
export class ContractIndexError extends HarnessError {
  constructor(message: string, code: ContractIndexErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

