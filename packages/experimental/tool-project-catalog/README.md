---
description: "Model tools over the project catalog service for listing, resolving, searching, checkout, and status."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-project-catalog

## Summary

This package registers model-facing tools over `ctx.projectCatalog` declared projects and runtime-managed projects:

- `gitlab_project_list`
- `project_list`
- `project_resolve`
- `project_search`
- `project_checkout`
- `project_info`

It does not own GitLab API writes or merge-request lifecycle; it only consumes the declared project catalog service.

## Use this package

Mount this tool package with `project-catalog`:

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
  config:
    checkoutRoot: D:/repos
    projects: [...]
- id: tool-project-catalog
  name: '@deepseek-ai/dsh-tool-project-catalog'
```

## Model Experience

Indirectly, through `gitlab_project_list`, `project_list`, `project_resolve`, `project_search`, `project_checkout`, and `project_info`.

#### KV Cache effect

Stable tool schemas keep prefix reuse predictable while each call appends bounded JSON text results.

## Known Limitations and Deferred Work

- Search is in-memory over declared projects, not remote code search.
- Merge-request creation and comments belong to later packages.

