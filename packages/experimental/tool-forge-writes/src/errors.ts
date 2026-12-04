/**
 * Failure classes of model-facing forge write tools.
 * @module @deepseek-ai/dsh-tool-forge-writes/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-routable failure classes of tool-forge-writes. */
export type ToolForgeWritesErrorCode =
  | 'TOOL_FORGE_WRITES_INVALID'
  | 'TOOL_FORGE_WRITES_RESPONSE_INVALID'

/** Typed failure of tool-forge-writes; route on `code`, never on `message`. */
export class ToolForgeWritesError extends HarnessError {
  constructor(message: string, code: ToolForgeWritesErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

