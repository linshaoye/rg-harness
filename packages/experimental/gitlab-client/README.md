---
description: "GitLab PAT REST client and authenticated clone/fetch helper service."
kind: "package-reference"
---

# @deepseek-ai/dsh-gitlab-client

## Summary

`ctx.gitlabClient` provides:

- PAT-authenticated GitLab REST calls
- authenticated `git clone` and `git fetch --prune` helpers with token scrubbing in captured diagnostics

It is the execution-layer primitive for later orchestration and draft-MR write tools.

## Use this package

Mount it in a profile with `subprocess` and `credentials`:

```yaml
- id: gitlab-client
  name: '@deepseek-ai/dsh-gitlab-client'
  config:
    gitlabTokenEnv: GITLAB_TOKEN
```

Default limits:

- `timeoutMs`: `60000`
- `graceMs`: `3000`
- `maxOutputBytes`: `65536`
- `maxResponseBytes`: `1048576`

## Model Experience

Indirectly, through packages that call this service to execute GitLab REST and git operations.

#### KV Cache effect

No direct effect: this service adds no model-visible schema or prompt text.

## Known Limitations and Deferred Work

- REST currently expects JSON responses.
- Clone/fetch helper does not yet expose higher-level checkout orchestration policy.

