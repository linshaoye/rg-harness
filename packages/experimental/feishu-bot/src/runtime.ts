/**
 * One long-lived Agent per Feishu chat, with ordered turns and incremental
 * progress delivery back to the originating chat.
 *
 * @module @deepseek-ai/dsh-feishu-bot/runtime
 */

import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { errorChain, createUserMessage } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import {
  FAILURE_MESSAGE,
  THINKING_LABEL,
  TOOL_LABEL,
  UNSUPPORTED_MESSAGE,
  chunkText,
  formatProgress,
  parseMessageText,
} from './text.ts'
import type { BotServices, FeishuIncomingMessage, FeishuMessenger } from './types.ts'

/** Agent-side settings resolved once from plugin config. */
export interface RuntimeConfig {
  /** Absolute workspace directory backing every chat Session. */
  readonly workspacePath: string
  /** Agent preset id, or `undefined` for the composition default. */
  readonly agentPreset: string | undefined
  /** Permission preset applied to new Sessions, or `undefined` to keep current policy. */
  readonly permissionPreset: string | undefined
  /** Whether reasoning and tool progress is streamed to Feishu. */
  readonly streamProgress: boolean
  /** Character threshold that flushes one accumulated progress message. */
  readonly progressChars: number
  /** Maximum characters in one delivered message. */
  readonly answerChunkChars: number
}

/** One chat's creation transaction and ordered turn queue. */
interface ChatState {
  readonly ready: Promise<AgentHandle>
  queue: Promise<void>
}

/** Read the last assistant text committed after `firstSeq` in one Session. */
function summarize(session: Session, firstSeq: SessionLogOffset): string {
  let started = false
  let text = ''
  const length = session.seq
  for (let seq = firstSeq; seq < length; seq++) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = session.eventAt(SessionSeq(seq))
    if (event === undefined) {
      throw new Error(`feishu-bot cannot read Session seq ${String(seq)} below length ${String(length)}`)
    }
    if (event.type === 'turn/start') {
      started = true
      continue
    }
    if (!started) continue
    if (event.type === 'assistant/message') {
      const joined = extractTextContent(event.data.message.content)
      if (joined !== '') text = joined
    }
  }
  return text
}

/** Known Feishu sender types that never originate a user instruction. */
function isAppSender(senderType: string | undefined): boolean {
  return senderType === 'app' || senderType === 'bot' || senderType === 'assistant'
}

/** Convert one durable turn to the newest assistant text, or a user-facing notice. */
function answerText(session: Session, firstSeq: SessionLogOffset): string {
  const text = summarize(session, firstSeq)
  return text === '' ? '本轮没有返回文本内容。' : text
}

/**
 * Owns all Feishu chat Sessions for one plugin instance.
 */
export class ChatBridge {
  private readonly chats = new Map<string, ChatState>()
  private closing = false

  /**
   * @param services - service instances captured from the plugin Context.
   * @param messenger - Feishu outbound operations.
   * @param config - resolved agent-side settings.
   */
  constructor(
    private readonly services: BotServices,
    private readonly messenger: FeishuMessenger,
    private readonly config: RuntimeConfig,
  ) {}

  /**
   * Accept one inbound message and serialize it behind the chat's prior turns.
   * @param message - normalized Feishu event payload.
   */
  enqueue(message: FeishuIncomingMessage): void {
    if (this.closing || isAppSender(message.senderType)) return
    this.services.logger.info(`feishu-bot: received ${message.messageType} from chat ${message.chatId}`)
    let state = this.chats.get(message.chatId)
    if (state === undefined) {
      const created: ChatState = {
        ready: this.createAgent(message.chatId),
        queue: Promise.resolve(),
      }
      created.ready.catch(() => {
        if (this.chats.get(message.chatId) === created) this.chats.delete(message.chatId)
      })
      this.chats.set(message.chatId, created)
      state = created
    }
    const target = state
    target.queue = target.queue
      .then(async () => {
        const handle = await target.ready
        await this.process(handle.agent, message)
      })
      .catch((error: unknown) => {
        this.services.logger.warn(`feishu-bot: chat ${message.chatId} turn failed: ${errorChain(error)}`)
        void this.deliver(message, FAILURE_MESSAGE).catch((deliveryError: unknown) => {
          this.services.logger.warn(`feishu-bot: failure notice failed: ${errorChain(deliveryError)}`)
        })
      })
  }

  /** Abort intake, drain queued turns, and dispose every owned Agent. */
  async dispose(): Promise<void> {
    this.closing = true
    const states = [...this.chats.values()]
    this.chats.clear()
    await Promise.allSettled(states.map(async (state) => {
      await state.queue
      const handle = await state.ready
      await handle.dispose()
    }))
  }

  /** Create and attach the Session that belongs to one Feishu chat. */
  private async createAgent(chatId: string): Promise<AgentHandle> {
    const services = this.services
    const preset = await services.agentPresets.resolve(this.config.agentPreset)
    await using presetScope = await services.agentPresets.acquireScope(preset.id)
    void presetScope
    if (this.config.permissionPreset !== undefined) {
      services.permissionPresets.resolve(this.config.permissionPreset)
    }
    const workspace = await services.workspaceRegistry.create(this.config.workspacePath)
    const sessionId = brandString<SessionId>(`feishu-${chatId.replace(/[^A-Za-z0-9_-]/g, '_')}-${randomUUID()}`)
    let handle: AgentHandle | undefined
    try {
      handle = await services.agents.create({
        sessionId,
        meta: { cwd: workspace.path, agentPreset: preset.id },
        agentOptions: { ...services.agentDefaultModel.currentSelection() },
        setup: async (agentCtx) => {
          await services.agentPresets.mount(agentCtx, preset.id)
        },
      })
      await workspace.attachSession(sessionId)
      if (this.config.permissionPreset !== undefined) {
        services.permissionPresets.set(handle.agent.session, this.config.permissionPreset)
      }
      return handle
    } catch (error: unknown) {
      if (handle !== undefined) {
        try {
          await handle.dispose()
        } catch (rollbackError: unknown) {
          services.logger.warn(`feishu-bot: chat ${chatId} rollback failed: ${errorChain(rollbackError)}`)
        }
      }
      throw error
    }
  }

  /** Run one user turn and deliver its progress and answer. */
  private async process(agent: Agent, message: FeishuIncomingMessage): Promise<void> {
    const text = parseMessageText(message.content, message.messageType)
    if (text === undefined) {
      await this.deliver(message, UNSUPPORTED_MESSAGE)
      return
    }
    const firstSeq = agent.session.seq
    const stopProgress = this.config.streamProgress
      ? this.startProgress(agent, message)
      : async () => {}
    try {
      agent.followup(createUserMessage({
        content: [{ type: 'text', text }],
        source: {
          kind: 'feishu',
          chatId: message.chatId,
          messageId: message.messageId,
          chatType: message.chatType,
        },
      }))
      await agent.whenIdle()
      await this.services.sessions.flush(agent.session)
      await stopProgress()
      for (const chunk of chunkText(answerText(agent.session, firstSeq), this.config.answerChunkChars)) {
        await this.deliver(message, chunk)
      }
    } finally {
      await stopProgress()
    }
  }

  /** Subscribe to one Agent's stream and flush reasoning/tool progress to Feishu. */
  private startProgress(agent: Agent, message: FeishuIncomingMessage): () => Promise<void> {
    let stopped = false
    let reasoning = ''
    const tools = new Set<string>()
    let pending: Promise<void> = Promise.resolve()
    const flush = async (): Promise<void> => {
      if (stopped && reasoning === '' && tools.size === 0) return
      const parts: string[] = []
      if (reasoning !== '') {
        parts.push(formatProgress(THINKING_LABEL, reasoning))
        reasoning = ''
      }
      for (const tool of tools) parts.push(formatProgress(TOOL_LABEL, tool))
      tools.clear()
      /* v8 ignore next -- a scheduled flush always carries reasoning or a tool. */
      if (parts.length === 0) return
      await this.deliver(message, parts.join('\n'))
    }
    const schedule = (): void => {
      pending = pending.then(flush).catch((error: unknown) => {
        this.services.logger.warn(`feishu-bot: progress delivery failed: ${errorChain(error)}`)
      })
    }
    const dispose = this.services.ctx.on('agent/assistant-stream', ({ agent: subject, frame }) => {
      if (stopped || subject !== agent || frame.type !== 'chunk') return
      const chunk = frame.chunk
      if (chunk.type === 'reasoning-delta') {
        if (chunk.text === '') return
        reasoning += chunk.text
        if (reasoning.length >= this.config.progressChars) schedule()
      } else if (chunk.type === 'tool-call-delta' && chunk.name !== undefined && chunk.name !== '') {
        tools.add(chunk.name)
        schedule()
      }
    })
    return async () => {
      dispose()
      stopped = true
      await pending
      await flush()
    }
  }

  /** Deliver progress to the chat and the final answer as a contextual reply. */
  private async deliver(message: FeishuIncomingMessage, text: string): Promise<void> {
    if (text === '') return
    if (message.chatType === 'group') await this.messenger.reply(message.messageId, text)
    else await this.messenger.send(message.chatId, text)
  }
}
