// From the final check on fix/deferred-lows (Clear ordering and storage failures).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeEach, vi } from 'vitest'

// The worker observes main-frame navigations through chrome.webRequest, writes
// each hop into the tab's preserve store and pushes it to the page as `ov-nav`.
// dist/background.js is evaluated against a chrome mock that keeps the
// listeners it registers, so tests can play a navigation's event sequence.

type Listener = (d: Record<string, unknown>) => void
type Row = Record<string, unknown> & { id: number }

const TAB = 7
const BASE = 1e12

let listeners: Record<string, Listener>
let session: Record<string, unknown>
let pushed: Row[]
let local: Record<string, unknown>
let runtimeListener: ((msg: unknown, sender: unknown, respond: (r: unknown) => void) => unknown) | null = null

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)) }

// keepSession: a restarted worker (evicted, then woken by an event) starts with
// empty memory but finds storage.session as the previous instance left it.
function loadWorker(allowed: string[] = ['app.test'], keepSession = false): void {
  listeners = {}
  if (!keepSession) session = {}
  pushed = []
  local = { ovAllowedHosts: allowed }
  const event = (name: string) => ({ addListener: vi.fn((fn: Listener) => { listeners[name] = fn }) })
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { onMessage: { addListener: vi.fn((fn: typeof runtimeListener) => { runtimeListener = fn }) } },
    storage: {
      local: { get: vi.fn(async (k: string) => ({ [k]: local[k] })) },
      session: {
        get: vi.fn(async (k: string) => (k in session ? { [k]: session[k] } : {})),
        set: vi.fn(async (o: Record<string, unknown>) => { Object.assign(session, structuredClone(o)) }),
        remove: vi.fn(async (k: string) => { delete session[k] }),
      },
      onChanged: { addListener: vi.fn() },
    },
    tabs: {
      onRemoved: { addListener: vi.fn() },
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
      create: vi.fn(async () => ({ id: TAB })),
      get: vi.fn(async () => ({ id: TAB, status: 'complete' })),
      remove: vi.fn(async () => {}),
      sendMessage: vi.fn(async (_tab: number, msg: { action: string; value: Row }) => {
        if (msg.action === 'ov-nav') pushed.push(msg.value)
      }),
    },
    webRequest: {
      onBeforeRequest: event('before'),
      onSendHeaders: event('headers'),
      onBeforeRedirect: event('redirect'),
      onCompleted: event('completed'),
      onErrorOccurred: event('error'),
    },
  }
  new Function(readFileSync(resolve(__dirname, '../dist/background.js'), 'utf8'))()
}

const stored = (): Row[] => (session[`ovTab_${TAB}`] as Row[] | undefined) ?? []
const fire = (name: string, d: Record<string, unknown>) => listeners[name]({ tabId: TAB, frameId: 0, type: 'main_frame', ...d })

beforeEach(() => loadWorker())
const send = (action: string, extra: Record<string, unknown> = {}) =>
  new Promise(resolve => runtimeListener!({ action, ...extra }, { tab: { id: TAB } }, resolve))
const sessionApi = () => (globalThis as unknown as { chrome: { storage: { session: Record<string, unknown> } } }).chrome.storage.session

describe('background — Clear ordering', () => {

  it('a Clear queued behind a slow save does not drop a navigation that starts after the click', async () => {
    // Slow storage write: the Clear sits in withTab behind it.
    const api = sessionApi()
    const realSet = api.set as (o: Record<string, unknown>) => Promise<void>
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    let first = true
    api.set = vi.fn(async (o: Record<string, unknown>) => { if (first) { first = false; await gate } return realSet(o) })
    void send('ov-preserve', { reqs: [{ id: 1, url: 'https://app.test/a', method: 'GET', kind: 'fetch', status: 200, ts: 1 }], wsDeltas: {} })
    await settle()
    const cleared = send('ov-clear-preserved')
    await settle()
    fire('before', { requestId: '71', url: 'https://app.test/after', method: 'GET', timeStamp: 0 })
    await settle()
    release()
    await cleared
    fire('completed', { requestId: '71', url: 'https://app.test/after', statusCode: 200, timeStamp: 9 })
    await settle()
    expect(stored()).toMatchObject([{ id: BASE + 71 * 32, status: 200 }])
  })

  it('does not let a failed storage remove during Clear bring back a pre-Clear navigation', async () => {
    fire('before', { requestId: '72', url: 'https://app.test/slow', method: 'GET', timeStamp: 0 })
    await settle()
    sessionApi().remove = vi.fn(() => Promise.reject(new Error('remove failed')))
    await send('ov-clear-preserved')
    fire('completed', { requestId: '72', url: 'https://app.test/slow', statusCode: 200, timeStamp: 9 })
    await settle()
    expect(stored()).toEqual([])
  })
})

describe('background — Clear vs navigations already under way', () => {
  it('a completion handled while a Clear waits in the tab queue does not write the row back', async () => {
    fire('before', { requestId: '80', url: 'https://app.test/slow', method: 'GET', timeStamp: 0 })
    await settle()
    const api = sessionApi()
    const realSet = api.set as (o: Record<string, unknown>) => Promise<void>
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    let first = true
    api.set = vi.fn(async (o: Record<string, unknown>) => { if (first) { first = false; await gate } return realSet(o) })
    void send('ov-preserve', { reqs: [{ id: 1, url: 'https://app.test/a', method: 'GET', kind: 'fetch', status: 200, ts: 1 }], wsDeltas: {} })
    await settle()
    const cleared = send('ov-clear-preserved')       // queued behind the slow write
    fire('completed', { requestId: '80', url: 'https://app.test/slow', statusCode: 200, timeStamp: 9 })
    await settle()                                   // handler holds the live flight; its save queues behind the Clear
    const pushedBefore = pushed.length
    release()
    await cleared
    await settle()
    expect(stored()).toEqual([])
    expect(pushed.length).toBe(pushedBefore)
  })
})
