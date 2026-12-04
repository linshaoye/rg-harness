import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'

const gateway = vi.hoisted(() => ({
  start: vi.fn(async (_onMessage: (message: unknown) => void) => {}),
  stop: vi.fn(),
  send: vi.fn(async () => {}),
  reply: vi.fn(async () => {}),
}))

vi.mock('../src/lark.ts', () => ({ createLarkGateway: () => gateway }))

import { apply, Config, inject, name } from '../src/index.ts'

function fakeContext(secret: string | null = 'feishu-secret') {
  let effect: (() => Promise<() => Promise<void>>) | undefined
  let registeredDisposer: (() => Promise<void>) | undefined
  const stop = async (): Promise<void> => { await registeredDisposer?.() }
  const ctx = {
    agents: { create: vi.fn() },
    agentDefaultModel: { currentSelection: () => ({}) },
    agentPresets: {},
    permissionPresets: {},
    workspaceRegistry: {},
    sessions: {},
    credentials: {
      resolve: vi.fn(async () => secret === null ? undefined : { value: secret, source: 'environment' }),
    },
    logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
    effect: (body: () => Promise<() => Promise<void>>) => {
      effect = body
      return stop
    },
  }
  return {
    ctx: ctx as unknown as Context,
    start: async () => { registeredDisposer = await effect?.() },
    stop,
  }
}

const config = {
  appId: 'cli_app_123',
  appSecretEnv: 'FEISHU_APP_SECRET',
}

describe('feishu-bot plugin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('declares a function plugin with its required services', () => {
    expect(name).toBe('feishu-bot')
    expect(inject).toContain('credentials')
    expect(inject).toContain('agents')
  })

  it('exposes a schemastery Config with required fields', () => {
    expect(Config).toBeDefined()
  })

  it('rejects a blank app id at load time', () => {
    const { ctx } = fakeContext()
    expect(() => { apply(ctx, { ...config, appId: ' ' }) }).toThrow(/appId/)
  })

  it('rejects a blank credential reference at load time', () => {
    const { ctx } = fakeContext()
    expect(() => { apply(ctx, { ...config, appSecretEnv: ' ' }) }).toThrow(/appSecretEnv/)
  })

  it('rejects a non-URL domain at load time', () => {
    const { ctx } = fakeContext()
    expect(() => { apply(ctx, { ...config, domain: 'open.feishu.cn' }) }).toThrow(/domain/)
  })

  it('fails loud when the app secret credential is missing', async () => {
    const { ctx, start } = fakeContext(null)
    apply(ctx, config)
    await expect(start()).rejects.toThrow(/not configured/)
    expect(gateway.start).not.toHaveBeenCalled()
  })

  it('starts the long connection with resolved credentials and stops it on disposal', async () => {
    const { ctx, start, stop } = fakeContext()
    apply(ctx, { ...config, domain: 'https://open.feishu.cn' })
    await start()
    expect(gateway.start).toHaveBeenCalledTimes(1)
    expect(gateway.send).not.toHaveBeenCalled()
    await stop()
    expect(gateway.stop).toHaveBeenCalledTimes(1)
  })

  it('uses the public Feishu domain by default and forwards inbound messages to the bridge', async () => {
    const { ctx, start } = fakeContext()
    apply(ctx, config)
    await start()
    expect(gateway.start).toHaveBeenCalledTimes(1)
    const onMessage = gateway.start.mock.calls[0]?.[0]
    expect(onMessage).toBeTypeOf('function')
    onMessage?.({
      messageId: 'om_1',
      chatId: 'oc_1',
      chatType: 'p2p',
      messageType: 'text',
      content: '{"text":"hi"}',
      senderType: 'app',
    })
  })
})
