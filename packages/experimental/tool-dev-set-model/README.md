---
description: "Model-facing dev_set_model tool for task-scoped selection and project-scoped persisted defaults."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-dev-set-model

## Summary

This package registers `dev_set_model` for development workflows:

- `scope=task`: change current agent model selection for subsequent steps.
- `scope=project`: persist `provider/model` into the selected project's `model` field in project-catalog settings.

## Use this package

Mount this tool package with `project-catalog` and `llm`:

```yaml
- id: project-catalog
  name: '@deepseek-ai/dsh-project-catalog'
- id: tool-dev-set-model
  name: '@deepseek-ai/dsh-tool-dev-set-model'
  config:
    projectCatalogSettingsNamespace: project-catalog
```

`scope=project` requires the settings service to be mounted and the namespace to match the project-catalog profile entry id.

## Model Experience

Indirectly, through `dev_set_model`.

#### KV Cache effect

Stable tool schema keeps prefix reuse predictable while each call appends bounded JSON results.

## Known Limitations and Deferred Work

- Project-scope persistence stores only `provider/model` in project-catalog `projects[*].model`; it does not persist reasoning effort.
- Task-scope updates affect subsequent steps of the current agent only.

