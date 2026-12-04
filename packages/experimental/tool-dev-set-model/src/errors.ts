/**
 * Failure classes of model selection tools for dev workflows.
 * @module @deepseek-ai/dsh-tool-dev-set-model/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-routable failure classes of tool-dev-set-model. */
export type ToolDevSetModelErrorCode =
  | 'TOOL_DEV_SET_MODEL_INVALID'
  | 'TOOL_DEV_SET_MODEL_SETTINGS_UNAVAILABLE'
  | 'TOOL_DEV_SET_MODEL_PROJECT_SETTINGS_INVALID'

/** Typed failure of tool-dev-set-model; route on `code`, never on `message`. */
export class ToolDevSetModelError extends HarnessError {
  constructor(message: string, code: ToolDevSetModelErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

