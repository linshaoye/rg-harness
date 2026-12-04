/**
 * Failure classes of development orchestration tools.
 * @module @deepseek-ai/dsh-tool-dev-orchestrator/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-routable failure classes of tool-dev-orchestrator. */
export type ToolDevOrchestratorErrorCode =
  | 'TOOL_DEV_ORCHESTRATOR_INVALID'

/** Typed failure of tool-dev-orchestrator; route on `code`, never on `message`. */
export class ToolDevOrchestratorError extends HarnessError {
  constructor(message: string, code: ToolDevOrchestratorErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

