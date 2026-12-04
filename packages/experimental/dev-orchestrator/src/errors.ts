/**
 * Failure classes of the development orchestrator service.
 * @module @deepseek-ai/dsh-dev-orchestrator/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-routable failure classes of the development orchestrator. */
export type DevOrchestratorErrorCode =
  | 'DEV_ORCHESTRATOR_INVALID'
  | 'DEV_ORCHESTRATOR_PERSISTENCE'
  | 'DEV_ORCHESTRATOR_PROJECT_NOT_FOUND'
  | 'DEV_ORCHESTRATOR_PROJECT_AMBIGUOUS'
  | 'DEV_ORCHESTRATOR_PROJECT_CYCLE'

/** Typed failure of the development orchestrator; route on `code`, never on `message`. */
export class DevOrchestratorError extends HarnessError {
  constructor(message: string, code: DevOrchestratorErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

