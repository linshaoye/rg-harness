/**
 * Failure classes of the project-catalog service.
 * @module @deepseek-ai/dsh-project-catalog/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-routable failure classes of the project catalog. */
export type CatalogErrorCode =
  | 'PROJECT_CATALOG_INVALID'
  | 'PROJECT_NOT_FOUND'
  | 'PROJECT_AMBIGUOUS'
  | 'PROJECT_NO_CHECKOUT'
  | 'PROJECT_BRANCH_NOT_FOUND'
  | 'PROJECT_GIT_FAILED'
  | 'PROJECT_NOT_ON_BRANCH'
  | 'GITLAB_TOKEN_MISSING'
  | 'PROJECT_CREDENTIALS_FAILED'

/** Typed failure of the project catalog; route on `code`, never on `message`. */
export class CatalogError extends HarnessError {
  // eslint-disable-next-line no-useless-constructor -- narrows `code` from `string` to CatalogErrorCode
  constructor(message: string, code: CatalogErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}
