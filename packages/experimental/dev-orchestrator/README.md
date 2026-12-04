---
description: "Dependency-aware multi-project development orchestrator over project catalog, contract index, and gitlab client."
kind: "package-reference"
---

# @deepseek-ai/dsh-dev-orchestrator

## Summary

`ctx.devOrchestrator` plans and executes project DAG stages from `ctx.projectCatalog`, then drives checkout and contract indexing through `ctx.projectCatalog` and `ctx.contractIndex`. It can optionally verify GitLab authentication by probing configured project hosts through `ctx.gitlabClient`, and can run frontend verification through `ctx.frontendVerify`.

## Use this package

Mount after the upstream execution services:

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
- id: gitlab-client
  name: '@deepseek-ai/dsh-gitlab-client'
- id: contract-index
  name: '@deepseek-ai/dsh-contract-index'
- id: frontend-verify
  name: '@deepseek-ai/dsh-frontend-verify'
- id: dev-orchestrator
  name: '@deepseek-ai/dsh-dev-orchestrator'
```

Core API:

- `plan(request)` returns staged DAG execution order
- `run(request)` executes stage-by-stage with dependency failure containment, optional request policy guards (`approvalRequired`/`approvalGranted`/`allowProjects`/`idempotencyKey`/`maxRunMs`), and optional per-project frontend verification

Optional config:

- `maxIdempotentResults`: in-memory idempotent result cache limit (default `128`)
- `idempotentStorePath`: absolute JSON file path for persisted idempotent results across service restarts

## Model Experience

Indirectly, through tools and orchestrators that invoke this service and present run outputs.

#### KV Cache effect

No direct effect: this service registers no model-visible schema or prompt text.

## Known Limitations and Deferred Work

- Frontend verification depends on `@deepseek-ai/dsh-frontend-verify`; when `request.frontendVerify` is set without that service mounted, the target project fails explicitly.
- Stage execution is currently sequential and deterministic, not parallelized within stage.
- `idempotencyKey` replay cache is in-memory per service instance, bounded by `maxIdempotentResults`, and does not survive process restart.
- `maxRunMs` enforces runtime budget across async execution steps; timed-out steps can still finish in the background if the upstream service cannot cancel in-flight work.

