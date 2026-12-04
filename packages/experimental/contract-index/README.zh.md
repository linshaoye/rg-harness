---
description: "按项目扫描 OpenAPI、Spring REST、Dubbo 契约并支持 dsh-contracts 覆写。"
kind: "package-reference"
---

# @deepseek-ai/dsh-contract-index

[English](README.md) | 中文

## 概述

`ctx.contractIndex` 基于 `ctx.projectCatalog`，按 `contracts.kind` 路由扫描项目契约：

- `openapi-client`
- `spring-rest`
- `dubbo-annotation`

每个项目可通过 `dsh-contracts.yaml` 覆写来增删索引结果。

## 使用本包

在 `project-catalog` 之后挂载：

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
  config: { projects: [...] }
- id: contract-index
  name: '@deepseek-ai/dsh-contract-index'
```

服务方法：

- `indexProject(projectId)`
- `indexAll()`
- `get(projectId)`
- `search(query)`

## 模型体验

间接地，通过消费契约索引结果的工具与编排器体现。

#### KV Cache 影响

无直接影响：本服务不注册模型可见 schema 或提示文本。

## 已知限制与待办工作

- 当前扫描器为保守的文本解析，不是完整语言 AST 解析。
- `dsh-contracts.yaml` 覆写解析目前支持较窄的 add/remove 结构。

