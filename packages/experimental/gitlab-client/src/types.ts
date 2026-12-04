/**
 * Public request and response vocabulary of the GitLab client service.
 * @module @deepseek-ai/dsh-gitlab-client/types
 */

/** JSON scalar values allowed in REST request and response bodies. */
export type JsonScalar = string | number | boolean | null

/** JSON value shape used by request bodies and parsed responses. */
export type JsonValue = JsonScalar | { [key: string]: JsonValue } | JsonValue[]

/** One REST call over PAT authentication. */
export interface GitLabRestRequest {
  /** GitLab host with or without scheme, for example `gitlab.example.com` or `http://172.17.189.70`. */
  host: string
  /**
   * Relative API path below `/api/v4/`, an absolute API path, or a full URL.
   * Relative examples: `projects`, `projects/group%2Frepo/merge_requests`.
   */
  path: string
  /** HTTP method. Defaults to `GET`. */
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Optional JSON body, encoded with UTF-8. */
  body?: JsonValue
  /** Additional request headers; `PRIVATE-TOKEN` is reserved for authentication. */
  headers?: Record<string, string>
}

/** One authenticated clone operation. */
export interface GitCloneRequest {
  /** Parent directory where `git clone` runs. */
  cwd: string
  /** Full repository URL, for example `https://gitlab.example.com/group/repo.git`. */
  remoteUrl: string
  /** Target checkout directory path passed to clone. */
  targetPath: string
  /** Optional branch passed as `--branch`. */
  branch?: string
}

/** One authenticated fetch operation. */
export interface GitFetchRequest {
  /** Existing checkout directory. */
  cwd: string
  /** Remote name passed to `git fetch --prune`. Defaults to `origin`. */
  remote?: string
}

