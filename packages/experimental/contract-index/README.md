---
description: "Project contract index scanners for OpenAPI, Spring REST, Dubbo, and dsh-contracts overrides."
kind: "package-reference"
---

# @deepseek-ai/dsh-contract-index

## Summary

`ctx.contractIndex` indexes declared project contracts from `ctx.projectCatalog` with scanner routing by `contracts.kind`:

- `openapi-client`
- `spring-rest`
- `dubbo-annotation`

Each project may provide `dsh-contracts.yaml` overrides to add or remove indexed contracts.

## Use this package

Mount `contract-index` after `project-catalog`:

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
  config: { projects: [...] }
- id: contract-index
  name: '@deepseek-ai/dsh-contract-index'
```

Service methods:

- `indexProject(projectId)`
- `indexAll()`
- `get(projectId)`
- `search(query)`

## Model Experience

Indirectly, through tools and orchestrators that consume indexed contracts.

#### KV Cache effect

No direct effect: this service registers no model-visible schema or prompt text.

## Known Limitations and Deferred Work

- Scanner parsing is conservative and text-based, not full-language AST parsing.
- `dsh-contracts.yaml` override parsing currently supports a narrow add/remove structure.

