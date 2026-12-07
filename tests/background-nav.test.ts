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

describe('background — navigation capture', () => {
  it('records a form POST, its 303 redirect and the GET that follows as separate rows', async () => {
    fire('before', {
      requestId: '42', url: 'https://app.test/login', method: 'POST', timeStamp: 1000,
      initiator: 'https://app.test', requestBody: { formData: { user: ['ada'], tags: ['a', 'b'] } },
    })
    fire('headers', { requestId: '42', url: 'https://app.test/login', requestHeaders: [{ name: 'Accept', value: 'text/html' }] })
    fire('redirect', {
      requestId: '42', url: 'https://app.test/login', statusCode: 303, timeStamp: 1080,
      redirectUrl: 'https://app.test/home', responseHeaders: [{ name: 'Location', value: '/home' }],
    })
    // The browser runs the redirected hop through onBeforeRequest again.
    fire('before', { requestId: '42', url: 'https://app.test/home', method: 'GET', timeStamp: 1081 })
    fire('completed', { requestId: '42', url: 'https://app.test/home', statusCode: 200, timeStamp: 1200, responseHeaders: [] })
    await settle()

    const rows = stored().sort((a, b) => a.id - b.id)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      id: BASE + 42 * 32, kind: 'nav', method: 'POST', url: 'https://app.test/login',
      status: 303, ms: 80, reqBody: 'user=ada&tags=a&tags=b',
      reqHeaders: [['Accept', 'text/html']], resHeaders: [['Location', '/home']],
      note: 'Redirected to https://app.test/home',
    })
    expect(rows[1]).toMatchObject({
      id: BASE + 42 * 32 + 1, method: 'GET', url: 'https://app.test/home', status: 200, ms: 120,
      reqBody: null, pageUrl: 'https://app.test/home',
    })
    // Every change is pushed to the page, final state last.
    expect(pushed.at(-1)).toMatchObject({ id: BASE + 42 * 32 + 1, status: 200 })
  })

  it('stamps each saved nav row with the worker clock it was saved at', async () => {
    const before = Date.now()
    fire('before', { requestId: '11', url: 'https://app.test/', method: 'GET', timeStamp: before })
    fire('completed', { requestId: '11', statusCode: 200, timeStamp: before + 50 })
    await settle()
    const [row] = stored()
    // A restored row is bounded by this, not by the reader's (possibly stepped) clock.
    expect(row.seenAt).toBeGreaterThanOrEqual(before)
    expect(row.seenAt).toBeLessThanOrEqual(Date.now())
  })

  it('keeps the method and body across a 307', async () => {
    fire('before', { requestId: '5', url: 'https://app.test/a', method: 'POST', timeStamp: 0, requestBody: { formData: { x: ['1'] } } })
    fire('redirect', { requestId: '5', statusCode: 307, timeStamp: 1, redirectUrl: 'https://app.test/b' })
    await settle()
    expect(stored().find(r => r.url === 'https://app.test/b')).toMatchObject({ method: 'POST', reqBody: 'x=1', status: 'pending' })
  })

  it('records a failed navigation with the network error', async () => {
    fire('before', { requestId: '9', url: 'https://app.test/down', method: 'GET', timeStamp: 0 })
    fire('error', { requestId: '9', url: 'https://app.test/down', timeStamp: 30, error: 'net::ERR_CONNECTION_REFUSED' })
    await settle()
    expect(stored()[0]).toMatchObject({ status: 'error', ms: 30, note: 'net::ERR_CONNECTION_REFUSED' })
  })

  it('records a navigation away from an allowed site, by its initiator', async () => {
    fire('before', { requestId: '3', url: 'https://sso.other/auth', method: 'GET', timeStamp: 0, initiator: 'https://app.test' })
    await settle()
    expect(stored()).toHaveLength(1)
  })

  it('ignores navigations that touch no allowed host', async () => {
    fire('before', { requestId: '1', url: 'https://elsewhere.test/', method: 'GET', timeStamp: 0 })
    fire('completed', { requestId: '1', statusCode: 200, timeStamp: 5 })
    await settle()
    expect(stored()).toHaveLength(0)
    expect(pushed).toHaveLength(0)
  })

  it('ignores prerenders and requests outside a tab', async () => {
    fire('before', { requestId: '2', url: 'https://app.test/', method: 'GET', timeStamp: 0, documentLifecycle: 'prerender' })
    fire('before', { requestId: '3', url: 'https://app.test/', method: 'GET', timeStamp: 0, tabId: -1 })
    await settle()
    expect(stored()).toHaveLength(0)
  })

  it('decodes a raw (non-form) body', async () => {
    const bytes = new TextEncoder().encode('{"q":1}').buffer
    fire('before', { requestId: '8', url: 'https://app.test/x', method: 'POST', timeStamp: 0, requestBody: { raw: [{ bytes }] } })
    await settle()
    expect(stored()[0].reqBody).toBe('{"q":1}')
  })
})

describe('background — site-map scan harvest', () => {
  it('returns the calls the scanned page made, not its own document load', async () => {
    vi.useFakeTimers()
    try {
      let reply: { reqs?: Row[] } | undefined
      runtimeListener!({ action: 'sm-scan', url: 'https://app.test/page' }, { tab: { id: 1 } }, r => { reply = r as { reqs?: Row[] } })
      await vi.advanceTimersByTimeAsync(0)
      // While the scan tab loads: its document request and one API call.
      fire('before', { requestId: '77', url: 'https://app.test/page', method: 'GET', timeStamp: 0 })
      fire('completed', { requestId: '77', statusCode: 200, timeStamp: 5 })
      await vi.advanceTimersByTimeAsync(0)
      runtimeListener!({ action: 'ov-preserve', reqs: [{ id: 1, url: 'https://app.test/api/x', method: 'GET', kind: 'fetch', status: 200, ts: 1 }], wsDeltas: {} },
        { tab: { id: TAB } }, () => {})
      await vi.advanceTimersByTimeAsync(3000)   // SM_SCAN_SETTLE_MS

      expect(reply?.reqs?.map(r => r.url)).toEqual(['https://app.test/api/x'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('background — preserve store under concurrent messages', () => {
  const send = (action: string, extra: Record<string, unknown> = {}) =>
    new Promise(resolve => runtimeListener!({ action, ...extra }, { tab: { id: TAB } }, resolve))
  const row = (id: number, url: string) => ({ id, url, method: 'GET', kind: 'fetch', status: 200, ts: 1 })

  it('does not overwrite a newer save with older stored copies while the store loads cold (#24)', async () => {
    session[`ovTab_${TAB}`] = [row(1, 'https://app.test/a-v1'), row(2, 'https://app.test/b')]
    loadWorker(['app.test'], true)   // restarted worker: memory empty, storage kept
    // A real storage read takes a while: snapshot at the call, answer later.
    const session$ = (globalThis as unknown as { chrome: { storage: { session: { get: unknown } } } }).chrome.storage.session
    session$.get = vi.fn((k: string) => {
      const snap = k in session ? { [k]: structuredClone(session[k]) } : {}
      return new Promise(resolve => setTimeout(() => resolve(snap), 5))
    })
    const first = send('ov-preserve', { reqs: [row(3, 'https://app.test/c')], wsDeltas: {} })
    const second = send('ov-preserve', { reqs: [row(1, 'https://app.test/a-v2')], wsDeltas: {} })
    await Promise.all([first, second])
    const byId = new Map(stored().map(r => [r.id, r.url]))
    expect(byId.get(1)).toBe('https://app.test/a-v2')
    expect(byId.get(2)).toBe('https://app.test/b')
    expect(byId.get(3)).toBe('https://app.test/c')
  })

  it('does not let a save already in progress undo a clear (#32)', async () => {
    session[`ovTab_${TAB}`] = [row(1, 'https://app.test/old')]
    loadWorker(['app.test'], true)
    const save = send('ov-preserve', { reqs: [row(2, 'https://app.test/before-clear')], wsDeltas: {} })
    const clear = send('ov-clear-preserved')
    await Promise.all([save, clear])
    await settle()
    expect(stored()).toEqual([])
    const reply = await send('ov-get-preserved') as { reqs: Row[] }
    expect(reply.reqs).toEqual([])
  })

  it('keeps saving normally after a clear', async () => {
    await send('ov-preserve', { reqs: [row(1, 'https://app.test/x')], wsDeltas: {} })
    await send('ov-clear-preserved')
    await send('ov-preserve', { reqs: [row(2, 'https://app.test/y')], wsDeltas: {} })
    await settle()
    expect(stored().map(r => r.id)).toEqual([2])
  })
})

describe('background — navigation across a worker restart (#43)', () => {
  it('finishes a navigation whose worker was evicted before it completed', async () => {
    fire('before', { requestId: '42', url: 'https://app.test/slow', method: 'GET', timeStamp: 1000 })
    await settle()
    expect(stored()[0]).toMatchObject({ status: 'pending' })
    loadWorker(['app.test'], true)   // evicted mid-download, woken by onCompleted
    fire('completed', { requestId: '42', url: 'https://app.test/slow', statusCode: 200, timeStamp: 46_000, responseHeaders: [] })
    await settle()
    expect(stored()).toHaveLength(1)
    expect(stored()[0]).toMatchObject({ id: BASE + 42 * 32, status: 200, ms: 45_000 })
    // The page is told, so its row stops "measuring".
    expect(pushed.at(-1)).toMatchObject({ id: BASE + 42 * 32, status: 200 })
  })

  it('carries on a redirect chain from its latest hop after a restart', async () => {
    fire('before', { requestId: '43', url: 'https://app.test/login', method: 'POST', timeStamp: 0, requestBody: { formData: { u: ['a'] } } })
    fire('redirect', { requestId: '43', statusCode: 303, timeStamp: 50, redirectUrl: 'https://app.test/home' })
    await settle()
    loadWorker(['app.test'], true)
    fire('before', { requestId: '43', url: 'https://app.test/home', method: 'GET', timeStamp: 51 })
    fire('completed', { requestId: '43', url: 'https://app.test/home', statusCode: 200, timeStamp: 90 })
    await settle()
    const rows = stored().sort((a, b) => a.id - b.id)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ id: BASE + 43 * 32, status: 303, method: 'POST' })
    expect(rows[1]).toMatchObject({ id: BASE + 43 * 32 + 1, status: 200, method: 'GET', url: 'https://app.test/home' })
  })

  it('does not reopen a finished hop when events arrive past the redirect cap', async () => {
    fire('before', { requestId: '50', url: 'https://app.test/r0', method: 'GET', timeStamp: 0 })
    for (let i = 0; i < 32; i++) fire('redirect', { requestId: '50', statusCode: 302, timeStamp: i + 1, redirectUrl: `https://app.test/r${i + 1}` })
    await settle()
    // The flight was dropped at the cap; recovery finds the last hop finished.
    fire('completed', { requestId: '50', url: 'https://app.test/r32', statusCode: 200, timeStamp: 100 })
    await settle()
    expect(stored().find(r => r.id === BASE + 50 * 32 + 31)?.status).toBe(302)
  })

  it('records an error for a navigation that failed after a restart', async () => {
    fire('before', { requestId: '44', url: 'https://app.test/down', method: 'GET', timeStamp: 0 })
    await settle()
    loadWorker(['app.test'], true)
    fire('error', { requestId: '44', url: 'https://app.test/down', timeStamp: 30, error: 'net::ERR_ABORTED' })
    await settle()
    expect(stored()[0]).toMatchObject({ status: 'error', note: 'net::ERR_ABORTED' })
  })
})

describe('background — Clear and storage failures', () => {
  const send = (action: string, extra: Record<string, unknown> = {}) =>
    new Promise(resolve => runtimeListener!({ action, ...extra }, { tab: { id: TAB } }, resolve))
  const row = (id: number, url: string) => ({ id, url, method: 'GET', kind: 'fetch', status: 200, ts: 1 })
  const sessionApi = () => (globalThis as unknown as { chrome: { storage: { session: { get: unknown } } } }).chrome.storage.session

  it('does not bring back a still-loading navigation\'s row after a Clear', async () => {
    fire('before', { requestId: '60', url: 'https://app.test/slow', method: 'GET', timeStamp: 0 })
    await settle()
    expect(stored()).toHaveLength(1)
    await send('ov-clear-preserved')
    const pushedBefore = pushed.length
    fire('headers', { requestId: '60', url: 'https://app.test/slow', requestHeaders: [] })
    fire('completed', { requestId: '60', url: 'https://app.test/slow', statusCode: 200, timeStamp: 900 })
    await settle()
    expect(stored()).toEqual([])
    expect(pushed.length).toBe(pushedBefore)
  })

  it('still records navigations that start after a Clear', async () => {
    await send('ov-clear-preserved')
    fire('before', { requestId: '61', url: 'https://app.test/next', method: 'GET', timeStamp: 0 })
    fire('completed', { requestId: '61', url: 'https://app.test/next', statusCode: 200, timeStamp: 10 })
    await settle()
    expect(stored()).toMatchObject([{ id: BASE + 61 * 32, status: 200 }])
  })

  it('does not overwrite the saved log when reading it fails once', async () => {
    session[`ovTab_${TAB}`] = [row(1, 'https://app.test/a'), row(2, 'https://app.test/b')]
    loadWorker(['app.test'], true)
    const api = sessionApi()
    const realGet = api.get as (k: string) => Promise<unknown>
    let fail = true
    api.get = vi.fn((k: string) => (fail ? Promise.reject(new Error('storage unavailable')) : realGet(k)))
    const first = await send('ov-preserve', { reqs: [row(3, 'https://app.test/c')], wsDeltas: {} }) as { ok: boolean }
    expect(first.ok).toBe(false)
    expect(stored().map(r => r.id)).toEqual([1, 2])   // untouched
    fail = false
    await send('ov-preserve', { reqs: [row(4, 'https://app.test/d')], wsDeltas: {} })
    expect(stored().map(r => r.id).sort()).toEqual([1, 2, 4])
  })

  it('still pushes a navigation row to the page when the saved log cannot be read', async () => {
    sessionApi().get = vi.fn(() => Promise.reject(new Error('storage unavailable')))
    fire('before', { requestId: '62', url: 'https://app.test/x', method: 'GET', timeStamp: 0 })
    await settle()
    expect(pushed.at(-1)).toMatchObject({ id: BASE + 62 * 32, status: 'pending' })
  })
})
