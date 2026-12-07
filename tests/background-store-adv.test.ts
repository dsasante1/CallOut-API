// Probes from the adversarial pass on fix/background-store-races.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeEach, vi } from 'vitest'

// Adversarial probes for fix/background-store-races. Same chrome mock shape as
// tests/background-nav.test.ts, plus a captured tabs.onRemoved listener and
// switchable storage latency.

type Listener = (d: Record<string, unknown>) => void
type Row = Record<string, unknown> & { id: number }

const TAB = 7
const TAB_B = 8
const BASE = 1e12

let listeners: Record<string, Listener>
let session: Record<string, unknown>
let pushed: Row[]
let local: Record<string, unknown>
let runtimeListener: ((msg: unknown, sender: unknown, respond: (r: unknown) => void) => unknown) | null = null
let onRemoved: ((tabId: number) => void) | null = null
let sessionGetDelay = 0
let sessionSetHang = false
let sessionGets: string[] = []

const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 2)) }

function loadWorker(allowed: string[] = ['app.test'], keepSession = false): void {
  listeners = {}
  if (!keepSession) session = {}
  pushed = []
  sessionGets = []
  local = { ovAllowedHosts: allowed }
  const event = (name: string) => ({ addListener: vi.fn((fn: Listener) => { listeners[name] = fn }) })
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { onMessage: { addListener: vi.fn((fn: typeof runtimeListener) => { runtimeListener = fn }) } },
    storage: {
      local: { get: vi.fn(async (k: string) => ({ [k]: local[k] })) },
      session: {
        get: vi.fn((k: string) => {
          sessionGets.push(k)
          const snap = k in session ? { [k]: structuredClone(session[k]) } : {}
          return sessionGetDelay ? new Promise(r => setTimeout(() => r(snap), sessionGetDelay)) : Promise.resolve(snap)
        }),
        set: vi.fn((o: Record<string, unknown>) => {
          if (sessionSetHang) return new Promise(() => { /* never settles */ })
          Object.assign(session, structuredClone(o))
          return Promise.resolve()
        }),
        remove: vi.fn(async (k: string) => { delete session[k] }),
      },
      onChanged: { addListener: vi.fn() },
    },
    tabs: {
      onRemoved: { addListener: vi.fn((fn: (id: number) => void) => { onRemoved = fn }) },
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

const fire = (name: string, d: Record<string, unknown>, tabId = TAB) =>
  listeners[name]({ tabId, frameId: 0, type: 'main_frame', ...d })
const send = (action: string, extra: Record<string, unknown> = {}, tabId = TAB) =>
  new Promise(r => runtimeListener!({ action, ...extra }, { tab: { id: tabId } }, r))

beforeEach(() => { sessionGetDelay = 0; sessionSetHang = false; loadWorker() })

describe('background — a closed tab\'s store stays gone', () => {
  it('leaves no stored log for a tab closed while a new navigation was being set up', async () => {
    sessionGetDelay = 5
    loadWorker(['app.test'], true)   // cold worker
    fire('before', { requestId: '50', url: 'https://app.test/next', method: 'GET', timeStamp: 0 })
    onRemoved!(TAB)                  // user closes the tab right after clicking
    await settle()
    // Chrome then reports the aborted request for the closed tab.
    fire('error', { requestId: '50', url: 'https://app.test/next', timeStamp: 5, error: 'net::ERR_ABORTED' })
    await settle()
    expect(Object.keys(session)).not.toContain(`ovTab_${TAB}`)
  })

  it('leaves no stored log for a tab closed between the two saves of a redirect', async () => {
    fire('before', { requestId: '51', url: 'https://app.test/a', method: 'GET', timeStamp: 0 })
    await settle()
    sessionGetDelay = 0
    fire('redirect', { requestId: '51', statusCode: 302, timeStamp: 5, redirectUrl: 'https://app.test/b' })
    // let the first save start, then close the tab
    await Promise.resolve(); await Promise.resolve()
    onRemoved!(TAB)
    await settle()
    expect(Object.keys(session)).not.toContain(`ovTab_${TAB}`)
  })
})

describe('background — navigation recovery stays cheap and per tab', () => {
  it('does not load a tab\'s stored log for a navigation to a host off the allowlist', async () => {
    session[`ovTab_${TAB}`] = [{ id: 1, url: 'https://x', method: 'GET', kind: 'fetch', status: 200, ts: 1 }]
    loadWorker(['app.test'], true)
    fire('before', { requestId: '60', url: 'https://other.test/', method: 'GET', timeStamp: 0 })
    fire('headers', { requestId: '60', url: 'https://other.test/', requestHeaders: [] })
    fire('completed', { requestId: '60', url: 'https://other.test/', statusCode: 200, timeStamp: 3 })
    await settle()
    expect(sessionGets).not.toContain(`ovTab_${TAB}`)
  })

  it('keeps recording navigations in one tab while another tab\'s store write is stalled', async () => {
    await send('ov-preserve', { reqs: [{ id: 1, url: 'https://app.test/x', method: 'GET', kind: 'fetch', status: 200, ts: 1 }], wsDeltas: {} })
    sessionSetHang = true
    void send('ov-preserve', { reqs: [{ id: 2, url: 'https://app.test/y', method: 'GET', kind: 'fetch', status: 200, ts: 1 }], wsDeltas: {} })
    await settle()
    sessionSetHang = false
    // Any main-frame event in tab A (even an unrelated host) now queues behind the hung op...
    fire('before', { requestId: '70', url: 'https://other.test/', method: 'GET', timeStamp: 0 })
    // ...and the global nav queue blocks tab B.
    fire('before', { requestId: '71', url: 'https://app.test/b', method: 'GET', timeStamp: 0 }, TAB_B)
    await settle()
    expect((session[`ovTab_${TAB_B}`] as Row[] | undefined)?.map(r => r.id)).toEqual([BASE + 71 * 32])
  })

  it('keeps recording navigations in one tab while another tab\'s store write is stalled, even on an allowed host', async () => {
    await send('ov-preserve', { reqs: [{ id: 1, url: 'https://app.test/x', method: 'GET', kind: 'fetch', status: 200, ts: 1 }], wsDeltas: {} })
    sessionSetHang = true
    void send('ov-preserve', { reqs: [{ id: 2, url: 'https://app.test/y', method: 'GET', kind: 'fetch', status: 200, ts: 1 }], wsDeltas: {} })
    await settle()
    sessionSetHang = false
    // Tab A's own navigation waits on its stalled store; tab B's must not.
    fire('before', { requestId: '72', url: 'https://app.test/next', method: 'GET', timeStamp: 0 })
    fire('before', { requestId: '73', url: 'https://app.test/b', method: 'GET', timeStamp: 0 }, TAB_B)
    await settle()
    expect((session[`ovTab_${TAB_B}`] as Row[] | undefined)?.map(r => r.id)).toEqual([BASE + 73 * 32])
  })
})

describe('background — saves cannot plant navigation rows', () => {
  it('ignores a saved row in the navigation id range instead of resuming it as a navigation', async () => {
    const forged = { id: BASE + 80 * 32, url: 'https://evil.test/x', method: 'GET', kind: 'nav', status: 'pending', ts: 0,
      reqHeaders: [['X-Forged', '1']], note: 'forged note' }
    await send('ov-preserve', { reqs: [forged], wsDeltas: {} })
    // a real navigation later gets requestId 80 (ids are small sequential integers)
    fire('completed', { requestId: '80', url: 'https://app.test/real', statusCode: 200, timeStamp: 10, responseHeaders: [] })
    await settle()
    expect(pushed.find(r => r.note === 'forged note')).toBeUndefined()
  })
})
