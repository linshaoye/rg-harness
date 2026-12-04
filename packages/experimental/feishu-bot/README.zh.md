---
description: "通过飞书长连接接收消息、交给 DeepSeek Harness 智能体处理，并把处理过程和结果回传同一会话的机器人插件。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-feishu-bot

[English](README.md) | 中文

## 概述

`dsh-feishu-bot` 是一个 Cordis 函数插件，使用飞书官方 `@larksuiteoapi/node-sdk` 长连接运行机器人。它参照飞书 echo bot 示例接收 `im.message.receive_v1` 事件并通过 `im/v1/message` 回复，但把回声换成真正的 DeepSeek Harness 智能体：每个飞书会话对应一个长期存活的 Agent，消息作为普通用户轮次进入，思考与工具调用进度持续回传，最终答案也发回同一会话。消息之间 Agent 保持存活，后续消息继续同一个 Session，并等待下一条指令。

## 目录

- [使用方式](#usage)
- [配置](#configuration)
- [消息流程](#message-flow)
- [组合方式](#composition)
- [模型体验](#model-experience)
- [已知限制与待办工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="usage"></a>
## 使用方式

创建飞书自建应用，开启机器人能力，以长连接方式订阅 `im.message.receive_v1` 事件，并授予你的会话所需的 `im:message` 及 `im:message.p2p_msg:readonly` / `im:message.group_msg:readonly` 权限。在启动环境中设置 `FEISHU_APP_ID` 和 `FEISHU_APP_SECRET`。

在源码目录中，通过本地 overlay 加载 Web profile：

```sh
pnpm dsh --profile web --patch ./packages/experimental/feishu-bot/cordis.patch.local.yml --no-open
```

在已安装环境中，把发布后的 bundle 安装到 profile 并在插件页启用，或把 `cordis.patch.yml` 中的条目加入 profile patch：

```sh
dsh plugin --profile web add @deepseek-ai/dsh-feishu-bot
dsh web --no-open
```

之后机器人会通过长连接监听消息，并为每个飞书会话保留一个 Agent。

<a id="configuration"></a>
## 配置

| 字段 | 必填 | 含义 |
|---|---|---|
| `appId` | 是 | 飞书应用的 App ID。 |
| `appSecretEnv` | 是 | 值为 App Secret 的凭据引用。 |
| `domain` | 否 | OpenAPI 域名，默认 `https://open.feishu.cn`。 |
| `workspacePath` | 否 | Session 所使用的工作目录，默认为进程工作目录。 |
| `agentPreset` | 否 | Agent 预设 id，省略时使用组合默认值。 |
| `permissionPreset` | 否 | 新建 Session 应用的权限预设，省略时保持当前策略。 |
| `streamProgress` | 否 | 是否回传思考与工具进度，默认 `true`。 |
| `progressChars` | 否 | 每条进度消息累积的思考字符数，默认 `200`。 |
| `answerChunkChars` | 否 | 每条答案消息的最大字符数，默认 `3000`。 |

随包提供的 `cordis.patch.yml` 从启动环境读取 `FEISHU_APP_ID`，并把 `appSecretEnv` 指向 `FEISHU_APP_SECRET`。密钥应存入 harness 凭据库或启动环境。飞书应用需要开启机器人能力，并以长连接（WebSocket）方式订阅 `im.message.receive_v1` 事件。

<a id="message-flow"></a>
## 消息流程

每条入站消息会从事件载荷中归一化。由应用或助手发出的消息会被忽略，避免回复循环。文本和帖子消息会被解析为纯文本，其他消息类型会收到简短的不支持提示。

每个 chat id 拥有一个惰性创建的 Agent，它使用 Workspace 支持的 Session、组合的默认模型选择和解析后的 Agent 预设。同一会话的消息会在前一轮之后串行执行。每轮开始时记录当前 Session 日志偏移，用 `feishu` 消息来源通过 `Agent.followup()` 送入文本，等待 `Agent.whenIdle()`，刷新 Session，再从持久化日志读取最后一条助手文本。

轮次运行期间，思考增量和工具调用名称会累积并作为简短进度消息回传。最终答案按换行拆分后发送：群聊对原消息做上下文回复，单聊直接发送到会话。失败会返回用户可见提示并写入警告日志，Agent 仍然保留以接收下一条指令。

<a id="composition"></a>
## 组合方式

在 Host 平面加载本插件，加载顺序位于 Agent、模型默认值、Agent 预设、权限预设、Workspace 注册表、Session 和凭据之后。这些服务都在 `inject` 中声明，Web profile 通过基础 bundle 提供。连接和所有聊天 Session 由同一个 `ctx.effect()` 拥有，卸载插件会停止 WebSocket 客户端、排空待处理轮次并释放所有 Agent。

<a id="model-experience"></a>
## 模型体验

### 飞书用户提示

#### 模型看到的内容

从一条飞书 `text` 或 `post` 消息中提取的文本，作为普通用户角色消息传入。`feishu` 来源会在 Session 日志中记录 chat id、消息 id 和会话类型用于溯源；插件不添加任何私有提示语。

#### Token 影响

每条被接受的飞书消息产生一条保留的用户角色消息，在常规压缩或修改历史之前都会贡献 token。进度和答案消息仅用于出站，不会重新进入模型请求。

#### KV Cache 影响

同一聊天 Session 内为追加式：每一轮扩展同一段对话前缀。不同聊天创建不同 Session，因此请求前缀相互独立。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与待办工作

- **仅支持文本和帖子** — 图片、文件、音频和交互式卡片会收到不支持提示。
- **聊天映射保存在内存中** — 进程重启会丢失 chat 到 Agent 的映射，下一条消息会新建 Session；不会恢复已持久化的 Session。
- **仅支持长连接** — 插件不提供 HTTP webhook 端点，飞书应用必须配置为 WebSocket 事件投递。
- **不做事件去重** — 飞书重复投递会触发重复轮次；幂等由提供方或未来的适配层负责。
- **进度按阈值触发** — 很短或很慢的思考流会在轮次结束时才回传，而不是按定时器回传。
- **每个插件实例共享预设** — 所有会话使用同一套 Agent 和权限预设。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
