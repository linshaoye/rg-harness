/**
 * Failure classes of the GitLab client service.
 * @module @deepseek-ai/dsh-gitlab-client/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable machine-routable failure classes of the GitLab client service. */
export type GitLabClientErrorCode =
  | 'GITLAB_CLIENT_INVALID'
  | 'GITLAB_TOKEN_MISSING'
  | 'GITLAB_REST_FAILED'
  | 'GITLAB_REST_TOO_LARGE'
  | 'GITLAB_GIT_FAILED'

/** Typed failure of the GitLab client service; route on `code`, never on `message`. */
export class GitLabClientError extends HarnessError {
  constructor(message: string, code: GitLabClientErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

