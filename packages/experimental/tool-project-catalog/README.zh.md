---
description: "基于 project catalog 服务的模型工具：列出、解析、搜索、检出与状态查询。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-project-catalog

[English](README.md) | 中文

## 概述

本包在 `ctx.projectCatalog` 的声明项目与运行时管理项目之上注册 6 个模型工具：

- `gitlab_project_list`
- `project_list`
- `project_resolve`
- `project_search`
- `project_checkout`
- `project_info`

它不负责 GitLab 写操作或 MR 生命周期；仅消费声明式项目目录服务。

## 使用本包

与 `project-catalog` 一起挂载：

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
  config:
    checkoutRoot: D:/repos
    projects: [...]
- id: tool-project-catalog
  name: '@deepseek-ai/dsh-tool-project-catalog'
```

## 模型体验

间接地，通过 `gitlab_project_list`、`project_list`、`project_resolve`、`project_search`、`project_checkout` 与 `project_info`。

#### KV Cache 影响

稳定工具 schema 有利于前缀复用；每次调用仅追加有界 JSON 文本结果。

## 已知限制与待办工作

- 搜索仅在已声明项目内存集合上执行，不是远程代码搜索。
- MR 创建与评论属于后续包。

