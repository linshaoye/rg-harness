---
description: "面向开发流程的 dev_set_model 工具：任务级切换与项目级持久化默认模型。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-dev-set-model

[English](README.md) | 中文

## 概述

本包注册 `dev_set_model`，用于开发流程中的模型切换：

- `scope=task`：修改当前 agent 后续步骤使用的模型选择。
- `scope=project`：把 `provider/model` 持久化到 project-catalog 对应项目的 `model` 字段。

## 使用本包

与 `project-catalog`、`llm` 一起挂载：

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
- id: tool-dev-set-model
  name: '@deepseek-ai/dsh-tool-dev-set-model'
  config:
    projectCatalogSettingsNamespace: project-catalog
```

`scope=project` 需要挂载 settings 服务，且 namespace 必须与 project-catalog 的 profile entry id 一致。

## 模型体验

间接地，通过 `dev_set_model` 体现。

#### KV Cache 影响

稳定工具 schema 有利于前缀复用；每次调用仅追加有界 JSON 结果。

## 已知限制与待办工作

- 项目级持久化当前只写入 `provider/model` 到 project-catalog `projects[*].model`，不会持久化 reasoning effort。
- 任务级切换只影响当前 agent 的后续步骤。

