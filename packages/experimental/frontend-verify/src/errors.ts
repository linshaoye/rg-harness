/**
 * Failure classes of frontend verification service.
 * @module @deepseek-ai/dsh-frontend-verify/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-routable failure classes of frontend-verify. */
export type FrontendVerifyErrorCode =
  | 'FRONTEND_VERIFY_INVALID'
  | 'FRONTEND_VERIFY_NOT_FOUND'
  | 'FRONTEND_VERIFY_START_FAILED'
  | 'FRONTEND_VERIFY_ASSERTION_FAILED'
  | 'FRONTEND_VERIFY_CAPTURE_FAILED'

/** Typed failure of frontend-verify; route on `code`, never on `message`. */
export class FrontendVerifyError extends HarnessError {
  constructor(message: string, code: FrontendVerifyErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

