---
description: "GitLab PAT REST 客户端与鉴权 clone/fetch 辅助服务。"
kind: "package-reference"
---

# @deepseek-ai/dsh-gitlab-client

[English](README.md) | 中文

## 概述

`ctx.gitlabClient` 提供：

- 基于 PAT 的 GitLab REST 调用
- 带鉴权的 `git clone` 与 `git fetch --prune` 辅助，并在捕获诊断中对 token 脱敏

它是后续编排器与 draft MR 写工具的执行层基础能力。

## 使用本包

在包含 `subprocess` 与 `credentials` 的 profile 中挂载：

```yaml
- id: gitlab-client
  name: '@deepseek-ai/dsh-gitlab-client'
  config:
    gitlabTokenEnv: GITLAB_TOKEN
```

默认限制：

- `timeoutMs`: `60000`
- `graceMs`: `3000`
- `maxOutputBytes`: `65536`
- `maxResponseBytes`: `1048576`

## 模型体验

间接地，通过调用该服务执行 GitLab REST 与 git 操作的上层包体现。

#### KV Cache 影响

无直接影响：本服务不新增任何模型可见 schema 或提示文本。

## 已知限制与待办工作

- 当前 REST 读取预期返回 JSON。
- clone/fetch 辅助尚未暴露更高层检出编排策略。

