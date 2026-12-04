/* oxlint-disable typescript/unbound-method -- vi.fn mocks are intentionally detached from their owners. */

import { describe, expect, it, vi } from 'vitest'
import { ChatBridge } from '../src/runtime.ts'
import type { RuntimeConfig } from '../src/runtime.ts'
import { FAILURE_MESSAGE, UNSUPPORTED_MESSAGE } from '../src/text.ts'
import type { BotServices, FeishuIncomingMessage, FeishuMessenger } from '../src/types.ts'

interface TurnEvent {
  readonly type: string
  readonly data?: { readonly message?: { readonly content: readonly { readonly type: string; readonly text: string }[] } }
}

interface HarnessOptions {
  readonly noAnswer?: boolean
  readonly attachFailure?: boolean
  readonly createFailure?: boolean
  readonly disposeFailure?: boolean
  readonly preTurnEvent?: boolean
  readonly missingEvent?: boolean
}

function harness(overrides: Partial<RuntimeConfig> = {}, options: HarnessOptions = {}) {
  const events: TurnEvent[] = []
  const messages: unknown[] = []
  const session = {
    seq: 0,
    eventAt(seq: number) { return options.missingEvent ? undefined : events[seq] },
    commit(event: TurnEvent) { events.push(event); this.seq = events.length },
  }
  let streamListener: ((payload: unknown) => void) | undefined
  let idle: () => Promise<void> = async () => {}
  const agent = {
    session,
    followup(message: unknown) {
      messages.push(message)
      queueMicrotask(() => {
        streamListener?.({
          agent,
          frame: { type: 'chunk', chunk: { type: 'reasoning-delta', text: '正在分析' } },
        })
        streamListener?.({
          agent,
          frame: { type: 'chunk', chunk: { type: 'tool-call-delta', name: 'grep' } },
        })
      })
      if (options.preTurnEvent) session.commit({ type: 'session/created' })
      session.commit({ type: 'turn/start' })
      if (!options.noAnswer) {
        session.commit({
          type: 'assistant/message',
          data: { message: { content: [{ type: 'text', text: '答案是 42' }] } },
        })
      }
    },
    whenIdle() { return idle() },
  }
  const dispose = options.disposeFailure === true
    ? vi.fn(async () => { throw new Error('dispose failed') })
    : vi.fn(async () => {})
  const attachSession = options.attachFailure === true
    ? vi.fn(async () => { throw new Error('attach failed') })
    : vi.fn(async () => {})
  const services = {
    ctx: {
      on: (name: string, listener: (payload: unknown) => void) => {
        if (name === 'agent/assistant-stream') streamListener = listener
        return () => { streamListener = undefined }
      },
    },
    agents: {
      create: vi.fn(async (createOptions: { setup?: (agentCtx: unknown, subject: unknown) => Promise<void> }) => {
        if (options.createFailure === true) throw new Error('create failed')
        await createOptions.setup?.({}, agent)
        return { agent, dispose }
      }),
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    agentPresets: {
      resolve: vi.fn(async (id?: string) => ({ id: id ?? 'standard' })),
      acquireScope: vi.fn(async () => ({ [Symbol.asyncDispose]: async () => {} })),
      mount: vi.fn(async () => ({})),
    },
    permissionPresets: { resolve: vi.fn(), set: vi.fn() },
    workspaceRegistry: { create: vi.fn(async (path: string) => ({ path, attachSession })) },
    sessions: { flush: vi.fn(async () => {}) },
    credentials: {},
    logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
  }
  const messenger: FeishuMessenger = {
    send: vi.fn(async () => {}),
    reply: vi.fn(async () => {}),
  }
  const config: RuntimeConfig = {
    workspacePath: '/tmp/workspace',
    agentPreset: undefined,
    permissionPreset: undefined,
    streamProgress: true,
    progressChars: 2,
    answerChunkChars: 3000,
    ...overrides,
  }
  const bridge = new ChatBridge(services as unknown as BotServices, messenger, config)
  return {
    bridge,
    messenger,
    services,
    messages,
    dispose,
    attachSession,
    setIdle: (next: () => Promise<void>) => { idle = next },
    emit: (frame: unknown) => streamListener?.({ agent, frame }),
    emitOther: (frame: unknown) => streamListener?.({ agent: {}, frame }),
    deliverDirect: (text: string) => (bridge as unknown as { deliver: (message: FeishuIncomingMessage, text: string) => Promise<void> })
      .deliver(incoming(), text),
  }
}

function incoming(message: Partial<FeishuIncomingMessage> = {}): FeishuIncomingMessage {
  return {
    messageId: 'msg-1',
    chatId: 'chat-1',
    chatType: 'p2p',
    messageType: 'text',
    content: JSON.stringify({ text: '帮我看一下代码' }),
    senderType: 'user',
    ...message,
  }
}

/** Drain microtasks so the bridge's promise-chained turns settle. */
async function settle(): Promise<void> {
  for (let index = 0; index < 6; index++) {
    await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
}

describe('ChatBridge', () => {
  it('creates one Agent per chat and reuses it for later instructions', async () => {
    const test = harness()
    test.bridge.enqueue(incoming())
    test.bridge.enqueue(incoming({ messageId: 'msg-2' }))
    await settle()
    expect(test.services.agents.create).toHaveBeenCalledTimes(1)
    expect(test.messages).toHaveLength(2)
    expect(test.messenger.send).toHaveBeenCalledWith('chat-1', '答案是 42')
    expect(test.attachSession).toHaveBeenCalledTimes(1)
  })

  it('replies to the original message in a group chat', async () => {
    const test = harness()
    test.bridge.enqueue(incoming({ chatType: 'group' }))
    await settle()
    expect(vi.mocked(test.messenger.reply).mock.calls.map(call => call[1])).toContain('答案是 42')
    expect(test.messenger.send).not.toHaveBeenCalled()
  })

  it('notifies unsupported message types without admitting a turn', async () => {
    const test = harness()
    test.bridge.enqueue(incoming({ messageType: 'image' }))
    await settle()
    expect(test.services.agents.create).toHaveBeenCalledTimes(1)
    expect(test.messages).toHaveLength(0)
    expect(test.messenger.send).toHaveBeenCalledWith('chat-1', UNSUPPORTED_MESSAGE)
  })

  it('ignores messages authored by an app', async () => {
    const test = harness()
    test.bridge.enqueue(incoming({ senderType: 'app' }))
    await settle()
    expect(test.services.agents.create).not.toHaveBeenCalled()
  })

  it('streams reasoning and tool progress before the final answer', async () => {
    const test = harness()
    test.bridge.enqueue(incoming())
    await settle()
    const calls = vi.mocked(test.messenger.send).mock.calls.map(call => call[1])
    expect(calls).toContain('思考中：正在分析\n调用工具：grep')
    expect(calls.at(-1)).toBe('答案是 42')
  })

  it('disables progress delivery when configured', async () => {
    const test = harness({ streamProgress: false })
    test.bridge.enqueue(incoming())
    await settle()
    expect(vi.mocked(test.messenger.send).mock.calls.map(call => call[1])).toEqual(['答案是 42'])
  })

  it('reports a failed turn and keeps the Agent for the next instruction', async () => {
    const test = harness()
    test.setIdle(() => Promise.reject(new Error('model unavailable')))
    test.bridge.enqueue(incoming())
    await settle()
    expect(test.services.logger.warn).toHaveBeenCalled()
    expect(test.messenger.send).toHaveBeenCalledWith('chat-1', FAILURE_MESSAGE)
    test.setIdle(() => Promise.resolve())
    test.bridge.enqueue(incoming({ messageId: 'msg-2' }))
    await settle()
    expect(test.messages).toHaveLength(2)
  })

  it('applies a configured permission preset to new Sessions', async () => {
    const test = harness({ permissionPreset: 'workspace-write' })
    test.bridge.enqueue(incoming())
    await settle()
    expect(test.services.permissionPresets.resolve).toHaveBeenCalledWith('workspace-write')
    expect(test.services.permissionPresets.set).toHaveBeenCalled()
  })

  it('splits a long answer into bounded chunks', async () => {
    const test = harness({ streamProgress: false, answerChunkChars: 3 })
    test.setIdle(async () => {})
    test.bridge.enqueue(incoming())
    await settle()
    expect(vi.mocked(test.messenger.send).mock.calls.map(call => call[1])).toEqual(['答案是', ' 42'])
  })

  it('disposes every owned Agent on teardown', async () => {
    const test = harness()
    test.bridge.enqueue(incoming())
    await settle()
    await test.bridge.dispose()
    expect(test.dispose).toHaveBeenCalledTimes(1)
    test.bridge.enqueue(incoming({ messageId: 'msg-2' }))
    await settle()
    expect(test.messages).toHaveLength(1)
  })

  it('logs a failure notice delivery error without rejecting', async () => {
    const test = harness({ streamProgress: false })
    test.setIdle(() => Promise.reject(new Error('boom')))
    vi.mocked(test.messenger.send).mockRejectedValueOnce(new Error('feishu down'))
    test.bridge.enqueue(incoming())
    await settle()
    expect(test.services.logger.warn).toHaveBeenCalledTimes(2)
  })

  it('ignores events before the turn and reports an empty answer', async () => {
    const test = harness({ streamProgress: false }, { preTurnEvent: true, noAnswer: true })
    test.bridge.enqueue(incoming())
    await settle()
    expect(test.messenger.send).toHaveBeenCalledWith('chat-1', '本轮没有返回文本内容。')
  })

  it('reports an unreadable Session log', async () => {
    const test = harness({ streamProgress: false }, { missingEvent: true })
    test.bridge.enqueue(incoming())
    await settle()
    expect(test.services.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/cannot read Session seq/))
  })

  it('retries a chat whose Agent creation failed', async () => {
    const test = harness({}, { createFailure: true })
    test.bridge.enqueue(incoming())
    await settle()
    expect(test.services.logger.warn).toHaveBeenCalled()
    test.bridge.enqueue(incoming({ messageId: 'msg-2' }))
    await settle()
    expect(test.services.agents.create).toHaveBeenCalledTimes(2)
  })

  it('disposes a half-created Agent when Workspace attachment fails', async () => {
    const test = harness({}, { attachFailure: true })
    test.bridge.enqueue(incoming())
    await settle()
    expect(test.dispose).toHaveBeenCalledTimes(1)
    expect(test.services.logger.warn).toHaveBeenCalled()
  })

  it('logs a rollback failure without replacing the original error', async () => {
    const test = harness({}, { attachFailure: true, disposeFailure: true })
    test.bridge.enqueue(incoming())
    await settle()
    const warnings = vi.mocked(test.services.logger.warn).mock.calls.map(call => String(call[0])).join(' ')
    expect(warnings).toContain('rollback failed')
    expect(warnings).toContain('attach failed')
  })

  it('ignores foreign stream frames and empty reasoning deltas', async () => {
    const test = harness()
    let release!: () => void
    test.setIdle(() => new Promise<void>((resolve) => { release = resolve }))
    test.bridge.enqueue(incoming())
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    test.emitOther({ type: 'chunk', chunk: { type: 'reasoning-delta', text: 'other' } })
    test.emit({ type: 'start' })
    test.emit({ type: 'chunk', chunk: { type: 'reasoning-delta', text: '' } })
    test.emit({ type: 'chunk', chunk: { type: 'usage' } })
    release()
    await settle()
    expect(vi.mocked(test.messenger.send).mock.calls.map(call => call[1])).not.toContain('思考中：other')
  })

  it('logs a progress delivery failure without rejecting the turn', async () => {
    const test = harness()
    vi.mocked(test.messenger.send).mockRejectedValueOnce(new Error('feishu down'))
    test.bridge.enqueue(incoming())
    await settle()
    expect(test.services.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/progress delivery failed/))
    expect(vi.mocked(test.messenger.send).mock.calls.map(call => call[1])).toContain('答案是 42')
  })

  it('does not send an empty delivery', async () => {
    const test = harness()
    await test.deliverDirect('')
    expect(test.messenger.send).not.toHaveBeenCalled()
    expect(test.messenger.reply).not.toHaveBeenCalled()
  })
})
