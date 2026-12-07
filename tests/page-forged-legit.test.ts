import { describe, it, expect, beforeEach, vi } from 'vitest'
import { loadOverlay, activateOverlay, sendToOverlay, flush, type OverlayApi } from './harness'

// Review probes: every shape src/injected.ts and src/background.ts really emit
// must pass normalizeRowMessage / applyWsFrame unchanged.

let ov: OverlayApi
const NAV_ID = 1e12 + 64
const T0 = 1_700_000_000_000
const el = { selector: 'body > button:nth-child(1)', label: 'Save' }

const fromPage = (data: Record<string, unknown>) =>
  window.dispatchEvent(new MessageEvent('message', { data: { __apiOverlay: true, ...data }, source: window, origin: location.origin }))

beforeEach(async () => {
  ov = loadOverlay()
  await activateOverlay()
})

describe('legit hook traffic survives intake unchanged', () => {
  it('fetch: pending -> status -> resBody -> readTs', async () => {
    const reqHeaders = [['content-type', 'application/json']]
    fromPage({ id: 1, url: 'https://a.test/x?q=1', method: 'POST', kind: 'fetch', status: 'pending', element: el, ts: T0, reqBody: '{"a":1}', reqHeaders })
    fromPage({ id: 1, url: 'https://a.test/x?q=1', method: 'POST', kind: 'fetch', status: 201, ms: 40, element: el, ts: T0, reqBody: '{"a":1}', reqHeaders, resHeaders: [['x', 'y']] })
    fromPage({ id: 1, resBody: '{"ok":true}' })
    fromPage({ id: 1, readTs: T0 + 50 })
    await flush()
    const r = ov.requests.get(1)
    expect(r).toMatchObject({ kind: 'fetch', status: 201, ms: 40, element: el, ts: T0, reqBody: '{"a":1}', resBody: '{"ok":true}', readTs: T0 + 50, reqHeaders, resHeaders: [['x', 'y']] })
    expect(r._lcResBody).toBe('{"ok":true}')
  })

  it('fetch/xhr error and null bodies/headers/element stay null', async () => {
    fromPage({ id: 1, url: 'https://a.test/x', method: 'GET', kind: 'xhr', status: 'pending', element: null, ts: T0, reqBody: null, reqHeaders: null })
    fromPage({ id: 1, url: 'https://a.test/x', method: 'GET', kind: 'xhr', status: 0, ms: 3, element: null, ts: T0, reqBody: null, resBody: null, reqHeaders: null, resHeaders: null })
    await flush()
    expect(ov.requests.get(1)).toMatchObject({ status: 0, reqBody: null, resBody: null, reqHeaders: null, resHeaders: null, element: null })
    fromPage({ id: 2, url: 'https://a.test/y', method: 'GET', kind: 'fetch', status: 'error', ms: 3, element: null, ts: T0, reqBody: null, reqHeaders: null })
    await flush()
    expect(ov.requests.get(2).status).toBe('error')
  })

  it('ws: pending -> 101 -> frames (string and [Binary]) -> closed, frames kept across updates', async () => {
    const base = { id: 1, url: 'wss://a.test/s', method: 'WS', kind: 'ws', element: el, ts: T0 }
    fromPage({ ...base, status: 'pending' })
    fromPage({ ...base, status: 101, ms: 12 })
    fromPage({ __wsMsg: true, wsId: 1, dir: 'sent', body: 'hi', ts: T0 + 1 })
    fromPage({ __wsMsg: true, wsId: 1, dir: 'recv', body: '[Binary]', ts: T0 + 2 })
    fromPage({ ...base, status: 'closed', ms: 900 })
    await flush()
    const r = ov.requests.get(1)
    expect(r.status).toBe('closed')
    expect(r.connectMs).toBe(12)
    expect(r.messages).toEqual([{ dir: 'sent', body: 'hi', ts: T0 + 1 }, { dir: 'recv', body: '[Binary]', ts: T0 + 2 }])
    expect(ov.rowHtml(r)).toContain('2fr')
    fromPage({ ...base, id: 2, status: 'pending' })
    fromPage({ ...base, id: 2, status: 'error', ms: 5 })
    await flush()
    expect(ov.requests.get(2).status).toBe('error')
  })

  it('beacon sent + async reqBody update', async () => {
    fromPage({ id: 1, url: 'https://a.test/b', method: 'POST', kind: 'beacon', status: 'sent', element: null, ts: T0, reqBody: '[Binary]' })
    fromPage({ id: 1, reqBody: '{"ev":1}' })
    await flush()
    expect(ov.requests.get(1)).toMatchObject({ kind: 'beacon', status: 'sent', reqBody: '{"ev":1}' })
  })

  it('sse: pending -> 200 -> named event frames -> retry pending -> closed', async () => {
    const base = { id: 1, url: 'https://a.test/e', method: 'GET', kind: 'sse', element: null, ts: T0 }
    fromPage({ ...base, status: 'pending' })
    fromPage({ ...base, status: 200, ms: 7 })
    fromPage({ __wsMsg: true, wsId: 1, dir: 'recv', body: 'data1', ts: T0 + 1 })
    fromPage({ __wsMsg: true, wsId: 1, dir: 'recv', body: '[tick] 5', ts: T0 + 2 })
    fromPage({ ...base, status: 'pending', ms: 30 })
    fromPage({ ...base, status: 'closed', ms: 60 })
    await flush()
    const r = ov.requests.get(1)
    expect(r.status).toBe('closed')
    expect(r.messages.map((m: { body: string }) => m.body)).toEqual(['data1', '[tick] 5'])
  })

  it('frames buffered before activation replay onto their stream row', async () => {
    ov = loadOverlay()
    const base = { id: 1, url: 'wss://a.test/s', method: 'WS', kind: 'ws', element: null, ts: T0 }
    fromPage({ ...base, status: 'pending' })
    fromPage({ ...base, status: 101, ms: 4 })
    fromPage({ __wsMsg: true, wsId: 1, dir: 'recv', body: 'early', ts: T0 + 1 })
    await activateOverlay()
    expect(ov.requests.get(1).messages).toEqual([{ dir: 'recv', body: 'early', ts: T0 + 1 }])
  })
})

describe('worker rows and restored rows', () => {
  it('ov-nav: pending -> redirect note -> completed keeps kind nav and note; error note kept', async () => {
    const rec = { id: NAV_ID, url: 'https://app.test/login', method: 'POST', kind: 'nav', status: 'pending', element: null, ts: T0, reqBody: 'u=a', pageUrl: 'https://app.test/login', note: 'Response body not available' }
    sendToOverlay({ action: 'ov-nav', value: rec })
    sendToOverlay({ action: 'ov-nav', value: { ...rec, status: 302, ms: 20, resHeaders: [['location', '/home']], note: 'Redirected to https://app.test/home' } })
    await flush()
    expect(ov.requests.get(NAV_ID)).toMatchObject({ kind: 'nav', status: 302, note: 'Redirected to https://app.test/home', pageUrl: 'https://app.test/login' })
    sendToOverlay({ action: 'ov-nav', value: { ...rec, id: NAV_ID + 1, status: 'error', ms: 5, note: 'net::ERR_ABORTED' } })
    expect(ov.requests.get(NAV_ID + 1).note).toBe('net::ERR_ABORTED')
  })

  it('restored stream row keeps its frames, restored nav row keeps its note, then live nav update lands', async () => {
    const ws = { id: 3, url: 'wss://a.test/s', method: 'WS', kind: 'ws', status: 'closed', element: el, ts: T0, ms: 50, connectMs: 4, messages: [{ dir: 'sent', body: 'a', ts: T0 + 1 }, { dir: 'recv', body: 'b', ts: T0 + 2 }] }
    const nav = { id: NAV_ID, url: 'https://app.test/', method: 'GET', kind: 'nav', status: 'pending', element: null, ts: T0 - 10, pageUrl: 'https://app.test/', note: 'n' }
    ov = loadOverlay({ replies: { 'ov-get-preserved': { ok: true, reqs: [ws, nav] } } })
    await activateOverlay()
    const restored = [...ov.requests.values()].find((r: { kind: string }) => r.kind === 'ws')
    expect(restored.id).toBeLessThan(0)
    expect(restored.messages).toHaveLength(2)
    expect(restored.connectMs).toBe(4)
    expect(ov.rowHtml(restored)).toContain('2fr')
    expect(ov.requests.get(NAV_ID).note).toBe('n')
    sendToOverlay({ action: 'ov-nav', value: { ...nav, status: 200, ms: 30 } })
    expect(ov.requests.get(NAV_ID)).toMatchObject({ kind: 'nav', status: 200, note: 'n' })
  })

  it('pins restore by key on hydrate and on live insert', async () => {
    ov = loadOverlay({
      storage: { local: { ovPinnedKeys: ['GET|https://a.test/p'] } },
      replies: { 'ov-get-preserved': { ok: true, reqs: [{ id: 9, url: 'https://a.test/p?x=1', method: 'GET', kind: 'fetch', status: 200, element: null, ts: T0 }] } },
    })
    await activateOverlay()
    const restoredId = [...ov.requests.keys()][0]
    expect(ov.pinnedIds.has(restoredId)).toBe(true)
    fromPage({ id: 1, url: 'https://a.test/p?y=2', method: 'GET', kind: 'fetch', status: 'pending', element: null, ts: T0, reqBody: null, reqHeaders: null })
    await flush()
    expect(ov.pinnedIds.has(1)).toBe(true)
  })

  it('flushPreserve sends legit frame deltas for a stream row already preserved', async () => {
    vi.useFakeTimers()
    try {
      ov = loadOverlay()
      sendToOverlay({ action: 'activate' })
      await vi.advanceTimersByTimeAsync(50)
      const base = { id: 1, url: 'wss://a.test/s', method: 'WS', kind: 'ws', element: null, ts: T0 }
      ov.handleOverlayMessage({ __apiOverlay: true, ...base, status: 101, ms: 3 })
      await vi.advanceTimersByTimeAsync(400)
      const send = (globalThis as unknown as { chrome: { runtime: { sendMessage: { mock: { calls: unknown[][] } } } } }).chrome.runtime.sendMessage
      send.mock.calls.length = 0
      ov.handleOverlayMessage({ __apiOverlay: true, __wsMsg: true, wsId: 1, dir: 'recv', body: 'z', ts: T0 + 9 })
      await vi.advanceTimersByTimeAsync(400)
      const preserve = send.mock.calls.map(c => c[0] as { action: string; wsDeltas?: Record<string, unknown> }).find(m => m.action === 'ov-preserve')
      expect(preserve?.wsDeltas).toEqual({ 1: [{ dir: 'recv', body: 'z', ts: T0 + 9 }] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('site map folds legit page rows but not nav rows', async () => {
    fromPage({ id: 1, url: 'https://a.test/api/u/1', method: 'GET', kind: 'fetch', status: 200, ms: 3, element: null, ts: T0, reqBody: null, reqHeaders: null })
    await flush()
    expect(ov.requests.get(1)._smFolded).toBe(true)
  })
})

describe('restored and live page rows keep worker-only fields out', () => {
  it('restores a page row that claims kind nav (older store) as a fetch', async () => {
    ov = loadOverlay({ replies: { 'ov-get-preserved': { ok: true, reqs: [{ id: 5, url: 'https://evil.test/', method: 'GET', kind: 'nav', status: 200, element: null, ts: T0, note: 'forged' }] } } })
    await activateOverlay()
    const row = [...ov.requests.values()][0]
    expect(row.note).toBeUndefined()        // note refused on restore...
    expect(row.kind).not.toBe('nav')        // ...but nav is not
  })

  it('refuses a note on a live page row', async () => {
    fromPage({ id: 1, url: 'https://a.test/x', method: 'GET', kind: 'fetch', status: 200, element: null, ts: T0, note: 'hidden body' })
    await flush()
    expect(ov.requests.get(1).note).toBeUndefined()
  })
})
