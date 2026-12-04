import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => {
  const dispatcher = { register: vi.fn(), unregister: vi.fn() }
  const wsClient = { start: vi.fn(async () => {}), close: vi.fn() }
  const message = { create: vi.fn(async () => {}), reply: vi.fn(async () => {}) }
  return {
    dispatcher,
    wsClient,
    message,
    Client: vi.fn(function () { return { im: { v1: { message } } } }),
    WSClient: vi.fn(function () { return wsClient }),
    EventDispatcher: vi.fn(function () { return dispatcher }),
  }
})

vi.mock('@larksuiteoapi/node-sdk', () => ({
  Client: sdk.Client,
  WSClient: sdk.WSClient,
  EventDispatcher: sdk.EventDispatcher,
}))

import { createLarkGateway } from '../src/lark.ts'

const options = {
  appId: 'cli_app_1',
  appSecret: 'secret',
  domain: 'https://open.feishu.cn',
}

function rawEvent() {
  return {
    sender: { sender_type: 'user' },
    message: {
      message_id: 'om_1',
      chat_id: 'oc_1',
      chat_type: 'group',
      message_type: 'text',
      content: '{"text":"hi"}',
    },
  }
}

describe('createLarkGateway', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('constructs both SDK clients with the same app identity', () => {
    createLarkGateway(options)
    expect(sdk.Client).toHaveBeenCalledWith(options)
    expect(sdk.WSClient).toHaveBeenCalledWith(options)
    expect(sdk.EventDispatcher).toHaveBeenCalledWith({})
  })

  it('registers receive_v1 and forwards normalized messages', async () => {
    const gateway = createLarkGateway(options)
    const onMessage = vi.fn()
    await gateway.start(onMessage)

    expect(sdk.dispatcher.register).toHaveBeenCalledTimes(1)
    expect(sdk.wsClient.start).toHaveBeenCalledWith({ eventDispatcher: sdk.dispatcher })

    const handlers = sdk.dispatcher.register.mock.calls[0]?.[0] as Record<string, (event: unknown) => void>
    handlers['im.message.receive_v1']?.(rawEvent())
    expect(onMessage).toHaveBeenCalledWith({
      messageId: 'om_1',
      chatId: 'oc_1',
      chatType: 'group',
      messageType: 'text',
      content: '{"text":"hi"}',
      senderType: 'user',
    })
  })

  it('stops the connection only when it was started', async () => {
    const gateway = createLarkGateway(options)
    gateway.stop()
    expect(sdk.wsClient.close).not.toHaveBeenCalled()
    await gateway.start(() => {})
    gateway.stop()
    expect(sdk.dispatcher.unregister).toHaveBeenCalledWith('im.message.receive_v1')
    expect(sdk.wsClient.close).toHaveBeenCalledWith({ force: true })
    gateway.stop()
    expect(sdk.wsClient.close).toHaveBeenCalledTimes(1)
  })

  it('sends chat messages through message.create', async () => {
    const gateway = createLarkGateway(options)
    await gateway.send('oc_1', '你好')
    expect(sdk.message.create).toHaveBeenCalledWith({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: 'oc_1', content: JSON.stringify({ text: '你好' }), msg_type: 'text' },
    })
  })

  it('replies through message.reply', async () => {
    const gateway = createLarkGateway(options)
    await gateway.reply('om_1', '收到')
    expect(sdk.message.reply).toHaveBeenCalledWith({
      path: { message_id: 'om_1' },
      data: { content: JSON.stringify({ text: '收到' }), msg_type: 'text' },
    })
  })
})
