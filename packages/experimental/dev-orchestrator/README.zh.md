---
description: "基于 project catalog、contract index 与 gitlab client 的多项目依赖编排服务。"
kind: "package-reference"
---

# @deepseek-ai/dsh-dev-orchestrator

[English](README.md) | 中文

## 概述

`ctx.devOrchestrator` 基于 `ctx.projectCatalog` 规划并执行项目 DAG 阶段，再通过 `ctx.projectCatalog` 与 `ctx.contractIndex` 驱动检出与契约索引。可选地，它可通过 `ctx.gitlabClient` 对项目所属 GitLab host 做鉴权探测，并通过 `ctx.frontendVerify` 执行前端验证。

## 使用本包

在上游执行服务之后挂载：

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

核心 API：

- `plan(request)`：返回分阶段 DAG 执行顺序
- `run(request)`：按阶段执行并对依赖失败做阻断隔离；支持请求级策略守卫（`approvalRequired`/`approvalGranted`/`allowProjects`/`idempotencyKey`/`maxRunMs`）与按项目可选前端验证

可选配置：

- `maxIdempotentResults`：内存幂等结果缓存上限（默认 `128`）
- `idempotentStorePath`：服务重启后仍可回放幂等结果的绝对 JSON 文件路径

## 模型体验

间接地，通过调用本服务并呈现执行结果的工具与编排器体现。

#### KV Cache 影响

无直接影响：本服务不注册模型可见 schema 或提示文本。

## 已知限制与待办工作

- 前端验证依赖 `@deepseek-ai/dsh-frontend-verify`；若设置 `request.frontendVerify` 但未挂载该服务，目标项目会显式失败。
- 当前阶段执行为顺序且确定性执行，尚未在同阶段内并行。
- `idempotencyKey` 的回放缓存仅保存在当前服务实例内存中，受 `maxIdempotentResults` 限制，且进程重启后不会保留。
- `maxRunMs` 会覆盖异步执行步骤的运行预算；若上游服务无法取消在途任务，超时步骤可能在后台继续完成。

