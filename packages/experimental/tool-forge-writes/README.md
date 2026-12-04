---
description: "Model tools for draft merge request creation, comments, and status over project catalog and gitlab client."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-forge-writes

## Summary

This package registers model-facing merge-request write tools over `ctx.projectCatalog` and `ctx.gitlabClient`:

- `mr_create` (draft-only merge request creation)
- `mr_comment`
- `mr_status`

The package intentionally does not expose merge operations.

## Use this package

Mount this tool package with `project-catalog` and `gitlab-client`:

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
- id: gitlab-client
  name: '@deepseek-ai/dsh-gitlab-client'
- id: tool-forge-writes
  name: '@deepseek-ai/dsh-tool-forge-writes'
```

## Model Experience

Indirectly, through `mr_create`, `mr_comment`, and `mr_status`.

#### KV Cache effect

Stable tool schemas keep prefix reuse predictable while each write appends bounded JSON results.

## Known Limitations and Deferred Work

- `mr_create` always creates draft merge requests and never marks ready or merges.
- Current behavior targets GitLab merge requests through the configured project catalog.

