---
description: "基于 project catalog 与 gitlab client 的 draft MR 创建、评论与状态查询模型工具。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-forge-writes

[English](README.md) | 中文

## 概述

本包在 `ctx.projectCatalog` 与 `ctx.gitlabClient` 之上注册面向模型的合并请求写工具：

- `mr_create`（仅创建 draft MR）
- `mr_comment`
- `mr_status`

本包刻意不暴露 merge 能力。

## 使用本包

与 `project-catalog` 和 `gitlab-client` 一起挂载：

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
- id: gitlab-client
  name: '@deepseek-ai/dsh-gitlab-client'
- id: tool-forge-writes
  name: '@deepseek-ai/dsh-tool-forge-writes'
```

## 模型体验

间接地，通过 `mr_create`、`mr_comment` 与 `mr_status` 体现。

#### KV Cache 影响

稳定工具 schema 有利于前缀复用；每次调用仅追加有界 JSON 结果。

## 已知限制与待办工作

- `mr_create` 始终创建 draft MR，不会标记 ready 或执行 merge。
- 当前行为面向 project catalog 中配置的 GitLab merge request。

