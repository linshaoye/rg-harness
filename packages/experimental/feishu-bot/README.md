---
description: "Feishu long-connected bot that relays chat messages to a DeepSeek Harness agent and returns progress and answers to the same chat."
kind: "package-bundle"
---

# @deepseek-ai/dsh-feishu-bot

English | [中文](README.zh.md)

## Summary

`dsh-feishu-bot` is a Cordis function plugin that runs a Feishu bot over the official `@larksuiteoapi/node-sdk` long connection. It follows the Feishu echo-bot example for receiving `im.message.receive_v1` and replying through `im/v1/message`, but replaces the echo with a real DeepSeek Harness Agent: one Agent per Feishu chat, ordinary user turns, streamed reasoning and tool progress, and the final answer back to the same chat. The Agent stays alive between messages, so later messages continue the same Session and wait for the next instruction.

## Table of Contents

- [Usage](#usage)
- [Configuration](#configuration)
- [Message flow](#message-flow)
- [Composition](#composition)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="usage"></a>
## Usage

Create a Feishu custom app, enable bot capability, subscribe to `im.message.receive_v1` in long-connection mode, and grant the `im:message` and `im:message.p2p_msg:readonly` / `im:message.group_msg:readonly` scopes needed for your chats. Set `FEISHU_APP_ID` and `FEISHU_APP_SECRET` in the launch environment.

From a source checkout, load the local overlay into the Web profile:

```sh
pnpm dsh --profile web --patch ./packages/experimental/feishu-bot/cordis.patch.local.yml --no-open
```

From a built installation, install the published bundle into a profile and enable it in Plugins, or add its `cordis.patch.yml` row to the profile patch:

```sh
dsh plugin --profile web add @deepseek-ai/dsh-feishu-bot
dsh web --no-open
```

The bot then listens on the long connection and keeps one Agent per Feishu chat.

<a id="configuration"></a>
## Configuration

| Field | Required | Meaning |
|---|---|---|
| `appId` | yes | Feishu application App ID. |
| `appSecretEnv` | yes | Credential reference whose value is the App Secret. |
| `domain` | no | OpenAPI domain; defaults to `https://open.feishu.cn`. |
| `workspacePath` | no | Directory backing chat Sessions; defaults to the process working directory. |
| `agentPreset` | no | Agent preset id; omission uses the composition default. |
| `permissionPreset` | no | Permission preset applied to new Sessions; omission keeps current policy. |
| `streamProgress` | no | Whether reasoning and tool progress is delivered; defaults to `true`. |
| `progressChars` | no | Reasoning characters per progress message; defaults to `200`. |
| `answerChunkChars` | no | Maximum characters per answer message; defaults to `3000`. |

The shipped `cordis.patch.yml` reads `FEISHU_APP_ID` from the launch environment and points `appSecretEnv` at `FEISHU_APP_SECRET`. Store the secret through the harness credential store or the launch environment. The Feishu application needs bot capability and the `im.message.receive_v1` event subscription using long connection (WebSocket) mode.

<a id="message-flow"></a>
## Message flow

One inbound message is normalized from the event payload. Messages authored by an app or assistant are ignored to prevent reply loops. Text and post messages are parsed to plain text; other message types receive a short unsupported-type notice.

Each chat id owns one lazily created Agent with a Workspace-backed Session, the composition's default model selection, and the resolved agent preset. Messages for the same chat are serialized behind earlier turns. Before each turn the bridge captures the current Session log offset, admits the text with `Agent.followup()` using a `feishu` message source, waits for `Agent.whenIdle()`, flushes the Session, and reads the last committed assistant text from the durable log.

While a turn runs, reasoning deltas and tool-call names are accumulated and delivered as short progress messages. The final answer is split on line boundaries and delivered afterwards: group chats get contextual replies to the original message, and p2p chats get messages sent to the chat. Failures produce a user-facing notice and a warning log; the Agent remains alive for the next instruction.

<a id="composition"></a>
## Composition

Load the plugin on the Host plane after agents, model defaults, agent presets, permission presets, the Workspace registry, Sessions, and credentials. Those services are declared in `inject`; the Web profile supplies them through its base bundle. The connection and all chat Sessions are owned by one `ctx.effect()`, so unloading the plugin stops the WebSocket client, drains queued turns, and disposes every Agent.

<a id="model-experience"></a>
## Model Experience

### Feishu user prompt

#### What the model sees

Exactly the text extracted from one Feishu `text` or `post` message, carried as an ordinary user-role message. The `feishu` source records the chat id, message id, and chat type in the Session log for provenance; the bridge adds no private prompt framing.

#### Token effect

One retained user-role message per accepted Feishu message, contributing tokens until ordinary compaction or history replacement changes the Session. Progress and answer messages are outbound only and never re-enter the model request.

#### KV Cache effect

Append-only within one chat Session: each turn extends the same conversation prefix. A different chat creates a different Session and therefore an independent request prefix.

## Known Limitations and Deferred Work

- **Text and post only** — images, files, audio, and interactive cards receive an unsupported-type notice.
- **In-memory chat mapping** — a process restart loses the chat-to-Agent mapping and the next message starts a new Session; persisted Sessions are not resumed.
- **Long connection only** — the plugin does not expose an HTTP webhook endpoint; the Feishu app must be configured for WebSocket event delivery.
- **No event deduplication** — repeated Feishu deliveries start repeated turns; idempotency belongs to the provider or a future adapter layer.
- **Threshold-based progress** — a short or slow reasoning stream is delivered when the turn ends rather than on a timer.
- **One preset per plugin instance** — all chats share the configured agent and permission presets.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
