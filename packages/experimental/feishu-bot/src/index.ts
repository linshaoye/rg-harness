/**
 * @deepseek-ai/dsh-feishu-bot — Feishu long-connected bot that drives one
 * long-lived DeepSeek Harness Agent per chat. User messages enter the Agent
 * as ordinary turns; reasoning, tool calls, and the final answer are delivered
 * back to the same chat, which then waits for the next instruction.
 *
 * @module @deepseek-ai/dsh-feishu-bot
 */

import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-workspace'
import z from '@deepseek-ai/schemastery'
import { createLarkGateway } from './lark.ts'
import { ChatBridge } from './runtime.ts'
import type { RuntimeConfig } from './runtime.ts'
import type { BotServices } from './types.ts'

export type * from './types.ts'

/** Stable Cordis plugin name. */
export const name = 'feishu-bot'

/** Core services required before the Feishu connection can start. */
export const inject = [
  'agents',
  'agentDefaultModel',
  'agentPresets',
  'permissionPresets',
  'workspaceRegistry',
  'sessions',
  'credentials',
]

/** Feishu application and bot behavior configuration. */
export interface Config {
  /** Feishu application App ID from the developer console. */
  readonly appId: string
  /** Credential reference resolving to the Feishu application App Secret. */
  readonly appSecretEnv: string
  /** OpenAPI domain; defaults to the public Feishu domain. */
  readonly domain?: string
  /** Workspace directory backing chat Sessions; defaults to the process working directory. */
  readonly workspacePath?: string
  /** Agent preset id; omitted uses the composition default. */
  readonly agentPreset?: string
  /** Permission preset applied to new Sessions; omitted keeps current policy. */
  readonly permissionPreset?: string
  /** Whether reasoning and tool progress is streamed to Feishu. */
  readonly streamProgress?: boolean
  /** Characters of accumulated reasoning before one progress message is sent. */
  readonly progressChars?: number
  /** Maximum characters in one delivered answer message. */
  readonly answerChunkChars?: number
}

/** Validates {@link Config}. */
export const Config: z<Config> = z.object({
  appId: z.string().min(1).required(),
  appSecretEnv: z.string().role('credential-ref').min(1).required(),
  domain: z.string().min(1),
  workspacePath: z.string().min(1),
  agentPreset: z.string().min(1),
  permissionPreset: z.string().min(1),
  streamProgress: z.boolean(),
  progressChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  answerChunkChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
})

/** Public Feishu OpenAPI domain. */
const DEFAULT_DOMAIN = 'https://open.feishu.cn'
/** Default accumulated reasoning length before one progress flush. */
const DEFAULT_PROGRESS_CHARS = 200
/** Default maximum length of one delivered answer chunk. */
const DEFAULT_ANSWER_CHUNK_CHARS = 3000

/** Validate fields that Schemastery cannot express. */
function assertConfig(config: Config): void {
  if (config.appId.trim() !== config.appId || config.appId === '') {
    throw new Error('feishu-bot appId must be a non-empty trimmed string')
  }
  if (config.appSecretEnv.trim() !== config.appSecretEnv || config.appSecretEnv === '') {
    throw new Error('feishu-bot appSecretEnv must be a non-empty trimmed credential reference')
  }
  if (config.domain !== undefined && !/^https?:\/\/\S+$/.test(config.domain)) {
    throw new Error('feishu-bot domain must be an absolute http(s) URL')
  }
}

/** Resolve deployment defaults once, before any asynchronous work begins. */
function resolveRuntimeConfig(config: Config): RuntimeConfig {
  return {
    workspacePath: resolve(process.cwd(), config.workspacePath ?? '.'),
    agentPreset: config.agentPreset,
    permissionPreset: config.permissionPreset,
    streamProgress: config.streamProgress ?? true,
    progressChars: config.progressChars ?? DEFAULT_PROGRESS_CHARS,
    answerChunkChars: config.answerChunkChars ?? DEFAULT_ANSWER_CHUNK_CHARS,
  }
}

/**
 * Connect one Feishu application and relay its chat messages to the harness.
 * @param ctx - plugin Context carrying the required core services.
 * @param config - validated application identity and bot behavior.
 * @throws when required strings are blank or the API domain is not an absolute URL.
 */
export function apply(ctx: Context, config: Config): void {
  assertConfig(config)
  const services: BotServices = {
    ctx,
    agents: ctx.agents,
    agentDefaultModel: ctx.agentDefaultModel,
    agentPresets: ctx.agentPresets,
    permissionPresets: ctx.permissionPresets,
    workspaceRegistry: ctx.workspaceRegistry,
    sessions: ctx.sessions,
    credentials: ctx.credentials,
    logger: ctx.logger,
  }
  const runtimeConfig = resolveRuntimeConfig(config)

  ctx.effect(async () => {
    const credential = await services.credentials.resolve(credentialRef(config.appSecretEnv))
    if (credential === undefined || credential.value === '') {
      throw new Error(`feishu-bot: credential "${config.appSecretEnv}" is not configured`)
    }
    const gateway = createLarkGateway({
      appId: config.appId,
      appSecret: credential.value,
      domain: config.domain ?? DEFAULT_DOMAIN,
    })
    const bridge = new ChatBridge(services, gateway, runtimeConfig)
    await gateway.start((message) => { bridge.enqueue(message) })
    ctx.logger.info(`feishu-bot: connected application ${config.appId}`)
    return async () => {
      gateway.stop()
      await bridge.dispose()
    }
  }, `feishu-bot: ${config.appId}`)
}
