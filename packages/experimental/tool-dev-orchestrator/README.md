---
description: "Model-facing development orchestration tools over dev-orchestrator and frontend-verify."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-dev-orchestrator

## Summary

This package registers two model-facing development orchestration tools:

- `dev_plan`: return staged DAG order from `ctx.devOrchestrator.plan`.
- `dev_run`: execute orchestration through `ctx.devOrchestrator.run` with optional branch overrides, request policy guards (`approvalRequired`/`approvalGranted`/`allowProjects`/`idempotencyKey`/`maxRunMs`), and frontend verification.

## Use this package

Mount with `dev-orchestrator`:

```yaml
- id: dev-orchestrator
  name: '@deepseek-ai/dsh-dev-orchestrator'
- id: tool-dev-orchestrator
  name: '@deepseek-ai/dsh-tool-dev-orchestrator'
```

`dev_run.frontendVerify` requires `@deepseek-ai/dsh-frontend-verify` to be mounted for the orchestrator.

## Model Experience

Indirectly, through `dev_plan` and `dev_run`.

#### KV Cache effect

Stable tool schemas keep prefix reuse predictable while each call appends bounded JSON results.

## Known Limitations and Deferred Work

- `dev_run.branches` is an explicit list of `{ project, branch }` entries; it does not infer branches from commit context.
- Frontend verification behavior depends on upstream `dev-orchestrator` and `frontend-verify` service capabilities.

