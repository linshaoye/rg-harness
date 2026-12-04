---
description: "Frontend dev-server lifecycle and readiness verification service."
kind: "package-reference"
---

# @deepseek-ai/dsh-frontend-verify

## Summary

`ctx.frontendVerify` starts frontend dev servers from declared projects, probes HTTP readiness, and stops sessions with bounded output tails for diagnostics.

## Use this package

Mount this package after `project-catalog` and a shell executor:

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
- id: shell
  name: '@deepseek-ai/dsh-bash-local'
- id: frontend-verify
  name: '@deepseek-ai/dsh-frontend-verify'
```

Core API:

- `start(request)` starts one dev-server session.
- `probe(request)` waits for readiness or returns timeout/exit evidence; optional regex assertions can fail on console/network error signatures in recent output.
- `verifyWithRepair(request)` runs bounded automatic repair rounds (`maxRepairRounds`) and reports explicit final failure attribution.
- `captureScreenshot(request)` runs one screenshot command in the session workdir and returns the produced artifact path.
- `stop(id)` stops the session and returns final process state.

## Model Experience

Indirectly, through tools and orchestrators that invoke this service and present run outputs.

#### KV Cache effect

No direct effect: this service registers no model-visible schema or prompt text.

## Known Limitations and Deferred Work

- Screenshot capture currently relies on a caller-provided shell command; browser-driver-native screenshot orchestration is not integrated yet.
- Session ids are in-memory within one runtime and are not persisted across restarts.

