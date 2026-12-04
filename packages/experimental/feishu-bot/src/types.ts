/**
 * Wire and lifecycle types for the Feishu bot bridge.
 *
 * @module @deepseek-ai/dsh-feishu-bot/types
 */

import type { Context } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** User prompt admitted from one Feishu chat message. */
    feishu: {
      readonly kind: 'feishu'
      readonly chatId: string
      readonly messageId: string
      readonly chatType: string
    }
  }
}

/** One incoming Feishu message event reduced to the fields this bridge consumes. */
export interface FeishuIncomingMessage {
  /** Feishu `message_id` of the inbound message. */
  readonly messageId: string
  /** Feishu `chat_id` that owns the long-lived Session. */
  readonly chatId: string
  /** Feishu `chat_type`, normally `p2p` or `group`. */
  readonly chatType: string
  /** Feishu `message_type`, for example `text` or `post`. */
  readonly messageType: string
  /** Raw JSON `content` string supplied by the event. */
  readonly content: string
  /** Feishu sender type; app-authored messages are ignored to prevent loops. */
  readonly senderType: string | undefined
}

/** Outbound Feishu message operations used by the bridge. */
export interface FeishuMessenger {
  /**
   * Send one text message to a chat.
   * @param chatId - destination chat id.
   * @param text - complete message text.
   */
  send(chatId: string, text: string): Promise<void>
  /**
   * Reply to one message in its chat.
   * @param messageId - inbound message id to reply to.
   * @param text - complete message text.
   */
  reply(messageId: string, text: string): Promise<void>
}

/** Inbound connection owned by one bridge instance. */
export interface FeishuGateway {
  /**
   * Start receiving events.
   * @param onMessage - called once per accepted inbound message.
   */
  start(onMessage: (message: FeishuIncomingMessage) => void): Promise<void>
  /** Stop receiving events and release the connection. */
  stop(): void
}

/** Services captured from the plugin Context before asynchronous work begins. */
export interface BotServices {
  /** Plugin Context, used only for reversible event registration. */
  readonly ctx: Context
  readonly agents: Context['agents']
  readonly agentDefaultModel: Context['agentDefaultModel']
  readonly agentPresets: Context['agentPresets']
  readonly permissionPresets: Context['permissionPresets']
  readonly workspaceRegistry: Context['workspaceRegistry']
  readonly sessions: Context['sessions']
  readonly credentials: Context['credentials']
  readonly logger: Context['logger']
}
