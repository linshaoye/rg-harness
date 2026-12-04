---
description: "以声明式目录管理 GitLab 开发项目，支持查找、检出、拉取与分支切换。"
kind: "package-reference"
---

# @deepseek-ai/dsh-project-catalog

[English](README.md) | 中文

## 概述

`ctx.projectCatalog` 保存运维声明的 GitLab 开发项目目录：项目名称、描述、架构分层、默认分支、本地检出路径、每项目模型默认值与契约来源声明。它把自由文本解析为项目、用配置的 GitLab 访问令牌 clone 或 fetch 检出、并进入目标分支。该包还提供运行时管理项目的远程方法，供工具与独立 UI 插件（`client-ui-admin-console`）调用；这些方法可以更新、提交、推送与删除受管检出，从该 UI 保存的项目写入 `project_catalog` 存储 domain，并在插件启动时恢复。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [深入探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在提供 `subprocess` 与 `credentials` 的 profile 中挂载本服务。`projects` 为空时服务拒绝启动——按 id 整块替换插入行，写入你自己的声明：

```yaml
- id: project-catalog
  config:
    checkoutRoot: D:/repos
    gitlabTokenEnv: GITLAB_TOKEN
    projects:
      - id: frontend
        label: Insight frontend
        description: Web console project
        layer: frontend
        gitlabHost: gitlab.example.com
        gitlabPath: riil-insight/riil-insight-frontend
        defaultBranch: main
        localPath: riil-insight-frontend
        dev:
          serve: pnpm dev --port {port}
        contracts:
          kind: openapi-client
          paths: [src/api/**]
        dependsOn: [appserver]
      - id: appserver
        label: Insight app server
        description: API service
        layer: backend
        gitlabHost: gitlab.example.com
        gitlabPath: riil-insight/riil-insight-appserver
        defaultBranch: develop
        localPath: riil-insight-appserver
        contracts:
          kind: spring-rest
          paths: [src/main/java/**/*Controller.java]
        dependsOn: [mdc]
      - id: mdc
        label: Insight data layer
        description: Data domain service
        layer: data
        gitlabHost: gitlab.example.com
        gitlabPath: riil-insight/riil-insight-mdc
        defaultBranch: main
        localPath: riil-insight-mdc
        contracts:
          kind: dubbo-annotation
          paths: [**/*Service.java]
```

`localPath` 可以是绝对路径，或相对 `checkoutRoot` 解析。访问令牌在每次操作时经凭据服务按 `GITLAB_TOKEN` 引用读取——设置环境变量或用 `dsh credentials` 存储；值本身绝不进入配置。

| 字段 | 默认 | 含义 |
|---|---|---|
| `projects` | 必填 | 至少声明一个项目；id 必须唯一，`dependsOn` 必须指向已声明 id 且无环。 |
| `checkoutRoot` | 无 | 相对 `localPath` 的解析基准目录。 |
| `gitlabTokenEnv` | `GITLAB_TOKEN` | 持有 GitLab 访问令牌的凭据引用。 |
| `gitCommand` | `git` | Git 可执行文件名或路径。 |
| `timeoutMs` | `300000` | 单条 Git 命令的截止时间。 |
| `graceMs` | `3000` | 子进程终止宽限期。 |
| `maxOutputBytes` | `65536` | Git 子进程每路输出捕获的字节数。 |

服务 API：`list()` 返回带检出存在性、描述与计算出的 `repositoryUrl` 的摘要；`get(id)` 返回一个解析后的项目；`resolve(text)` 按 id、label、description、GitLab 路径、仓库 URL、短仓库名或检出路径匹配（精确匹配到多个时抛错）；`ensureCheckout(id, { branch? })` 缺失时 clone，否则 fetch `--prune`，然后进入分支——本地已有分支直接切换，否则基于 `origin/<branch>` 建跟踪分支；`refresh(id)` 只拉取不切分支；`status(id)` 报告分支与提交。运行时管理 API：`listManagedProjects()` 为每行标明来源（`declared` 或 `saved`）；`saveManagedProject(request)` 在记录落盘后才返回，因此保存的项目可跨重启保留；`updateManagedProject(id)` 对无检出的项目 clone，否则从 `origin` 快进当前分支并报告 HEAD 是否移动；`commitManagedProject(id, message)` 暂存包括未跟踪文件在内的全部改动，工作区干净时返回 `committed: false`；`pushManagedProject(id)` 把当前分支推送到 `origin` 并设置上游；`deleteManagedProject(id)` 删除记录与本服务存储的令牌，但绝不删除检出目录。从列表中移除的声明项目会在重启后重新出现，因为 profile 配置仍是它的所有者。配置错误在启动时抛出；运行期失败抛出带稳定 code 的 `CatalogError`。

### 验证

```sh
pnpm exec vitest run packages/experimental/project-catalog/tests
```

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

| 源文件 | 职责 |
|---|---|
| [`src/spec.ts`](src/spec.ts) | 配置 schema 与启动期解析：品牌化 id、绝对路径、依赖存在性、无环、分支名文法。 |
| [`src/git.ts`](src/git.ts) | 经 subprocess 接缝的有界 Git 运行，注入 GitLab 令牌头并对输出脱敏。 |
| [`src/index.ts`](src/index.ts) | 服务本体：查找、解析、ensureCheckout/refresh/status。 |
| [`src/errors.ts`](src/errors.ts) | `CatalogError` 的 code。 |

Git 认证通过 `http.extraHeader` 发送 `Authorization: Basic <base64 oauth2:<token>>`；捕获的 stdout/stderr 在构造任何消息前先剔除令牌。

</details>

-----

<a id="further-exploration"></a>
## 深入探索

- [Subprocess 接缝](../../subprocess/subprocess/README.zh.md) —— Git 执行器使用的执行原语。
- [凭据接缝](../../credentials/credentials/README.zh.md) —— 令牌引用如何按操作解析。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过调用本服务的消费工具与编排包；服务自身不注册任何工具、提示或 Session 事件。

#### KV Cache 影响

零直接影响：服务不增加任何模型输入，前缀复用不受影响。

## 已知限制与待办工作

- **访问令牌出现在 argv** —— `http.extraHeader` 配置元素使令牌出现在子进程 argv 中，宿主进程列表可见；捕获输出已脱敏，但 argv 暴露是该传输方式固有的。
- **不做强制操作** —— 更新使用 `pull --ff-only`：分叉的分支会失败，而不是合并或变基，因此本地提交绝不会被 UI 改写。推送分叉分支同样失败，交由运维决定。
- **删除保留文件** —— `deleteManagedProject` 只删除记录与本服务存储的令牌；检出目录绝不会被删除，未跟踪与已提交的工作都会保留。
- **声明项目删除后会回来** —— profile 声明的项目存在于配置中，从运行时列表移除只维持到下次启动。
- **尚无 MR 操作** —— 合并请求创建与契约索引属于后续包（`gitlab-client`、`contract-index`）；本服务只管理检出。
- **clone 假设声明的默认分支存在** —— `clone --branch <defaultBranch>` 在声明过期时响亮失败；修正配置是恢复路径，不做回退猜测。
- **进入分支时不处理脏工作区** —— 进入分支对未提交变更不做任何拦截；Git 自身的拒绝以 `PROJECT_GIT_FAILED` 呈现。
- **Windows 路径大小写** —— `resolve()` 对路径做小写比较，盘符大小写差异可解析，但仅大小写不同的路径会归到同一项目。
