/**
 * Feishu OpenAPI and long-connection adapter built on the official Node SDK.
 * Mirrors the echo-bot example: one `Client` for OpenAPI calls and one
 * `WSClient` subscribed to `im.message.receive_v1`.
 *
 * @module @deepseek-ai/dsh-feishu-bot/lark
 */

import * as Lark from '@larksuiteoapi/node-sdk'
import type { FeishuGateway, FeishuIncomingMessage, FeishuMessenger } from './types.ts'

/** Connection settings resolved from plugin config and credentials. */
export interface LarkGatewayOptions {
  /** Feishu application App ID. */
  readonly appId: string
  /** Feishu application App Secret. */
  readonly appSecret: string
  /** OpenAPI domain, for example `https://open.feishu.cn`. */
  readonly domain: string
}

/** Adapter that both receives Feishu events and sends Feishu messages. */
export type LarkGateway = FeishuGateway & FeishuMessenger

/**
 * Construct the official-SDK adapter for one Feishu application.
 * @param options - validated application identity and API domain.
 * @returns a gateway whose connection starts only when `start()` is called.
 */
export function createLarkGateway(options: LarkGatewayOptions): LarkGateway {
  const base = {
    appId: options.appId,
    appSecret: options.appSecret,
    domain: options.domain,
  }
  const client = new Lark.Client(base)
  const wsClient = new Lark.WSClient(base)
  const dispatcher = new Lark.EventDispatcher({})
  const eventKey = 'im.message.receive_v1'
  let started = false

  return {
    async start(onMessage: (message: FeishuIncomingMessage) => void): Promise<void> {
      dispatcher.register({
        [eventKey]: (data) => {
          onMessage({
            messageId: data.message.message_id,
            chatId: data.message.chat_id,
            chatType: data.message.chat_type,
            messageType: data.message.message_type,
            content: data.message.content,
            senderType: data.sender.sender_type,
          })
        },
      })
      await wsClient.start({ eventDispatcher: dispatcher })
      started = true
    },
    stop(): void {
      if (!started) return
      dispatcher.unregister(eventKey)
      wsClient.close({ force: true })
      started = false
    },
    async send(chatId: string, text: string): Promise<void> {
      await client.im.v1.message.create({
        params: { receive_id_type: 'chat_id' },
        data: {
          receive_id: chatId,
          content: JSON.stringify({ text }),
          msg_type: 'text',
        },
      })
    },
    async reply(messageId: string, text: string): Promise<void> {
      await client.im.v1.message.reply({
        path: { message_id: messageId },
        data: {
          content: JSON.stringify({ text }),
          msg_type: 'text',
        },
      })
    },
  }
}
