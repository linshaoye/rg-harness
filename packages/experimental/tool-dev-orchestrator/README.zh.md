---
description: "面向模型的开发编排工具，基于 dev-orchestrator 与 frontend-verify。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-dev-orchestrator

[English](README.md) | 中文

## 概述

本包注册两个面向模型的开发编排工具：

- `dev_plan`：通过 `ctx.devOrchestrator.plan` 返回分阶段 DAG 顺序。
- `dev_run`：通过 `ctx.devOrchestrator.run` 执行编排，支持分支覆写、请求级策略守卫（`approvalRequired`/`approvalGranted`/`allowProjects`/`idempotencyKey`/`maxRunMs`）与可选前端验证。

## 使用本包

与 `dev-orchestrator` 一起挂载：

```yaml
- id: dev-orchestrator
  name: '@deepseek-ai/dsh-dev-orchestrator'
- id: tool-dev-orchestrator
  name: '@deepseek-ai/dsh-tool-dev-orchestrator'
```

`dev_run.frontendVerify` 依赖 `@deepseek-ai/dsh-frontend-verify` 在 orchestrator 上游已挂载。

## 模型体验

间接地，通过 `dev_plan` 与 `dev_run` 体现。

#### KV Cache 影响

稳定工具 schema 有利于前缀复用；每次调用仅追加有界 JSON 结果。

## 已知限制与待办工作

- `dev_run.branches` 采用显式 `{ project, branch }` 列表，不会从提交上下文自动推断分支。
- 前端验证行为受上游 `dev-orchestrator` 与 `frontend-verify` 服务能力约束。

