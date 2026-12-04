---
description: "Declared catalog of GitLab development projects with lookup, checkout, fetch, and branch switching."
kind: "package-reference"
---

# @deepseek-ai/dsh-project-catalog

English | [中文](README.zh.md)

## Summary

`ctx.projectCatalog` holds the operator-declared directory of GitLab development projects: names, descriptions, architecture layers, default branches, local checkout paths, per-project model defaults, and contract-source declarations. It resolves free text to a project, clones or fetches checkouts with a configured GitLab access token, and enters branches. The package also exposes runtime-managed project remote methods used by tools and by a separate UI plugin (`client-ui-admin-console`); those methods update, commit, push, and delete managed checkouts, and projects saved from that UI are written to the `project_catalog` storage domain and restored when the plugin starts. Consumer tools (`tool-project-catalog`) and the planned dev orchestrator read this service.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the service in a profile that supplies `subprocess` and `credentials`. The service refuses to boot while `projects` is empty — replace the inserted row by id with your own declarations:

```yaml
- id: project-catalog
  config:
    checkoutRoot: D:/repos
    gitlabTokenEnv: GITLAB_TOKEN
    projects:
      - id: frontend
        label: Insight frontend
        description: Web console project
        layer: frontend
        gitlabHost: gitlab.example.com
        gitlabPath: riil-insight/riil-insight-frontend
        defaultBranch: main
        localPath: riil-insight-frontend
        dev:
          serve: pnpm dev --port {port}
        contracts:
          kind: openapi-client
          paths: [src/api/**]
        dependsOn: [appserver]
      - id: appserver
        label: Insight app server
        description: API service
        layer: backend
        gitlabHost: gitlab.example.com
        gitlabPath: riil-insight/riil-insight-appserver
        defaultBranch: develop
        localPath: riil-insight-appserver
        contracts:
          kind: spring-rest
          paths: [src/main/java/**/*Controller.java]
        dependsOn: [mdc]
      - id: mdc
        label: Insight data layer
        description: Data domain service
        layer: data
        gitlabHost: gitlab.example.com
        gitlabPath: riil-insight/riil-insight-mdc
        defaultBranch: main
        localPath: riil-insight-mdc
        contracts:
          kind: dubbo-annotation
          paths: [**/*Service.java]
```

`localPath` may be absolute or relative to `checkoutRoot`. The access token is read per operation through the credentials service under the `GITLAB_TOKEN` reference — set the environment variable or store it with `dsh credentials`; the value never appears in configuration.

| Field | Default | Meaning |
|---|---|---|
| `projects` | Required | At least one declared project; ids must be unique and `dependsOn` must reference declared ids without cycles. |
| `checkoutRoot` | None | Base directory for relative `localPath` values. |
| `gitlabTokenEnv` | `GITLAB_TOKEN` | Credential reference holding the GitLab access token. |
| `gitCommand` | `git` | Git executable name or path. |
| `timeoutMs` | `300000` | Deadline for one Git command. |
| `graceMs` | `3000` | Subprocess termination grace. |
| `maxOutputBytes` | `65536` | Captured bytes per Git subprocess output stream. |

Service API: `list()` returns summaries with checkout presence, description, and computed `repositoryUrl`; `get(id)` returns one resolved project; `resolve(text)` matches id, label, description, GitLab path, repository URL, short repository name, or checkout path (ambiguous exact matches throw); `ensureCheckout(id, { branch? })` clones when absent, otherwise fetches `--prune`, then enters the branch — an existing local branch directly, otherwise a tracking branch off `origin/<branch>`; `refresh(id)` fetches without switching; `status(id)` reports branch and commit. Runtime-managed API: `listManagedProjects()` names each row's source (`declared` or `saved`); `saveManagedProject(request)` returns only after the record is durable, so saved projects survive restarts; `updateManagedProject(id)` clones an absent checkout, otherwise fast-forwards the current branch from `origin` and reports whether HEAD moved; `commitManagedProject(id, message)` stages every change including untracked files and reports `committed: false` when the tree is clean; `pushManagedProject(id)` pushes the current branch to `origin` and sets its upstream; `deleteManagedProject(id)` removes the record and this service's stored token but never the checkout directory. A declared project removed from the list returns after a restart because the profile configuration stays its owner. Configuration errors throw at load; runtime failures throw `CatalogError` with stable codes.

### Verification

```sh
pnpm exec vitest run packages/experimental/project-catalog/tests
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| Source | Responsibility |
|---|---|
| [`src/spec.ts`](src/spec.ts) | Config schema and load-time resolution: branded ids, absolute paths, dependency existence, acyclicity, branch-name grammar. |
| [`src/git.ts`](src/git.ts) | Bounded Git runs over the subprocess seam with GitLab token headers and output scrubbing. |
| [`src/index.ts`](src/index.ts) | The service: lookup, resolve, ensureCheckout/refresh/status. |
| [`src/errors.ts`](src/errors.ts) | `CatalogError` codes. |

Git authentication sends `Authorization: Basic <base64 oauth2:<token>>` through `http.extraHeader`; captured stdout/stderr is scrubbed of the token before any message is built.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Subprocess seam](../../subprocess/subprocess/README.md) — the execution primitive the Git runner uses.
- [Credentials seam](../../credentials/credentials/README.md) — how the token reference resolves per operation.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through consumer tools and orchestration packages that call this service; the service registers no tools, prompts, or Session events itself.

#### KV Cache effect

Zero-direct token effect: the service adds no model input, so prefix reuse is unaffected.

## Known Limitations and Deferred Work

- **Access token in argv** — the `http.extraHeader` configuration element carries the token in the child's argv, visible in host process listings; captured output is scrubbed, but argv exposure is inherent to this transport.
- **No force operations** — updating is `pull --ff-only`: a diverged branch fails instead of merging or rebasing, so local commits are never rewritten from the UI. Pushing a diverged branch fails the same way and leaves the decision to the operator.
- **Deletion keeps files** — `deleteManagedProject` removes the record and the token this service stored; the checkout directory is never deleted, so untracked and committed work survives.
- **Declared projects return after deletion** — a project the profile declares lives in the configuration, so removing it from the runtime list lasts until the next start.
- **No MR operations yet** — merge-request creation and contract indexing belong to later packages (`gitlab-client`, `contract-index`); this service only manages checkouts.
- **Clone assumes declared default branch exists** — `clone --branch <defaultBranch>` fails loud when the declaration is stale; correcting the config is the recovery, no fallback guessing.
- **No dirty-state handling on branch entry** — checkout entry refuses nothing about uncommitted changes; Git's own refusal surfaces as `PROJECT_GIT_FAILED`.
- **Windows path case** — `resolve()` lowercases paths for comparison, so drive-letter case differences resolve, but paths that differ only by case map to one project.
