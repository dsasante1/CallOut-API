import { describe, it, expect, beforeEach, vi } from 'vitest'
import { loadOverlay, activateOverlay, sendToOverlay, flush, req, type OverlayApi } from './harness'

// The page can post anything the hook could, plus things it never would. None
// of it may become markup, break an export, or reach a worker-owned row.

let ov: OverlayApi
const NAV_ID = 1e12 + 64

const fromPage = (data: Record<string, unknown>) =>
  window.dispatchEvent(new MessageEvent('message', { data: { __apiOverlay: true, ...data }, source: window, origin: location.origin }))
const post = (msg: Record<string, unknown>) => ov.handleOverlayMessage({ __apiOverlay: true, ...msg })
const markup = '<img src=x onerror="window.__pwned=1">'

beforeEach(async () => {
  ov = loadOverlay()
  await activateOverlay()
  ;(window as unknown as { __pwned?: number }).__pwned = undefined
})

describe('forged rows never become markup (#16)', () => {
  it('turns a forged status into an error at intake', () => {
    post(req({ id: 1, status: markup }))
    expect(ov.requests.get(1).status).toBe('error')
    expect(ov.rowHtml(ov.requests.get(1))).not.toContain('<img')
  })

  it('escapes a forged status in the log row, e.g. on a row restored from an older build', () => {
    const html = ov.rowHtml(req({ id: -1, status: markup }))
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })

  it('renders no forged frame time, direction or body as markup, even from a restored row', async () => {
    // A row restored from the store may carry frames an older build accepted.
    const stored = req({
      id: 1, kind: 'sse', url: 'https://a.test/e', status: 200,
      messages: [
        { dir: 'recv', body: 'ok', ts: 5 },
        { dir: `recv"><img src=x>`, body: 'x', ts: 1 },
        { dir: 'recv', body: 'x', ts: markup },
      ],
    })
    ov = loadOverlay({ replies: { 'ov-get-preserved': { ok: true, reqs: [stored] } } })
    await activateOverlay()
    const row = [...ov.requests.values()][0]
    const html = ov.detailPanelHtml(row)
    expect(html).not.toContain('<img')
    expect(ov.rowHtml(row)).toContain('1fr')
  })
})

describe('frames come only from well-formed hook deltas on stream rows (#45)', () => {
  it('ignores a frame carrying an ordinary id and a worker-owned wsId', async () => {
    sendToOverlay({ action: 'ov-nav', value: req({ id: NAV_ID, kind: 'nav', url: 'https://app.test/', status: 200 }) })
    fromPage({ __wsMsg: true, id: 1, wsId: NAV_ID, dir: 'recv', body: 'x', ts: 1 })
    await flush()
    expect(ov.requests.get(NAV_ID).messages).toBeUndefined()
  })

  it('does not attach frames to a non-stream row', () => {
    post(req({ id: 1, kind: 'fetch' }))
    post({ __wsMsg: true, wsId: 1, dir: 'recv', body: 'x', ts: 1 })
    expect(ov.requests.get(1).messages).toBeUndefined()
  })

  it('drops frames with a forged direction, body or time', () => {
    post(req({ id: 1, kind: 'ws', method: 'WS', status: 101 }))
    post({ __wsMsg: true, wsId: 1, dir: '"><b>', body: 'x', ts: 1 })
    post({ __wsMsg: true, wsId: 1, dir: 'recv', body: { toString: 1 }, ts: 1 })
    post({ __wsMsg: true, wsId: 1, dir: 'recv', body: 'x', ts: '1<b>' })
    post({ __wsMsg: true, wsId: 1, dir: 'recv', body: 'ok', ts: 2 })
    expect(ov.requests.get(1).messages).toEqual([{ dir: 'recv', body: 'ok', ts: 2 }])
  })

  it('never takes a messages array from a row message', () => {
    post(req({ id: 1, kind: 'ws', method: 'WS', status: 101, messages: [{ dir: 'recv', body: 'forged', ts: 1 }] }))
    post(req({ id: 1, kind: 'ws', method: 'WS', status: 101, messages: { length: markup } }))
    expect(ov.requests.get(1).messages).toBeUndefined()
    expect(ov.rowHtml(ov.requests.get(1))).not.toContain('<img')
  })
})

describe('a page row cannot pass itself off as a navigation (#51)', () => {
  it('refuses kind "nav" on insert and on update', () => {
    post(req({ id: 1, kind: 'nav' }))
    expect(ov.requests.get(1).kind).toBe('fetch')
    post(req({ id: 2, kind: 'xhr' }))
    post(req({ id: 2, kind: 'nav' }))
    expect(ov.requests.get(2).kind).toBe('xhr')
    expect(ov.rowHtml(ov.requests.get(2))).not.toContain('>doc<')
  })

  it('still shows worker navigation rows as navigations', () => {
    sendToOverlay({ action: 'ov-nav', value: req({ id: NAV_ID, kind: 'nav', url: 'https://app.test/', status: 200 }) })
    expect(ov.requests.get(NAV_ID).kind).toBe('nav')
  })
})

describe('a forged field type cannot throw out of the message handler', () => {
  it('keeps a row whose url or bodies are not strings, and keeps handling later messages', () => {
    post(req({ id: 1, url: 42, reqBody: 5, resBody: { a: 1 } }))
    post(req({ id: 2, url: 'https://a.test/next' }))
    expect(ov.requests.has(1)).toBe(true)
    expect(ov.requests.get(2).url).toBe('https://a.test/next')
  })
})

describe('rows restored from an older store are checked too', () => {
  it('restores a stored row with a non-string url and bodies without breaking the log', async () => {
    const stored = req({ id: 1, url: 42, reqBody: 5, status: markup, reqHeaders: 'x' })
    ov = loadOverlay({ replies: { 'ov-get-preserved': { ok: true, reqs: [stored] } } })
    await activateOverlay()
    const row = [...ov.requests.values()][0]
    expect(row).toMatchObject({ url: '42', reqBody: null, status: 'error', reqHeaders: null })
    expect(() => ov.renderList()).not.toThrow()
  })
})

describe('page-supplied fields are size-capped at intake', () => {
  it('caps a forged header list, header values and the url', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => [`h${i}`, 'v'])
    many[0] = ['x-big', 'v'.repeat(100_000)]
    post(req({ id: 1, url: 'https://a.test/' + 'p'.repeat(200_000), reqHeaders: many }))
    const row = ov.requests.get(1)
    expect(row.reqHeaders).toHaveLength(500)
    expect(row.reqHeaders[0][1].length).toBe(16_384)
    expect(row.url.length).toBe(65_536)
  })

  it('leaves ordinary headers and urls untouched', () => {
    post(req({ id: 1, url: 'https://a.test/x?q=1', reqHeaders: [['Accept', 'application/json']] }))
    expect(ov.requests.get(1)).toMatchObject({ url: 'https://a.test/x?q=1', reqHeaders: [['Accept', 'application/json']] })
  })
})

describe('frame times', () => {
  it('shows each frame\'s time since its connection opened, in the pane and the copied text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const t0 = 1_700_000_000_000
    post(req({ id: 1, kind: 'ws', method: 'WS', status: 101, ts: t0 }))
    post({ __wsMsg: true, wsId: 1, dir: 'recv', body: 'hello', ts: t0 + 1240 })
    post({ __wsMsg: true, wsId: 1, dir: 'sent', body: 'early?', ts: t0 - 5 })
    const html = ov.detailPanelHtml(ov.requests.get(1))
    expect(html).toContain('+1.24s')
    expect(html).not.toContain('1700000001240')
    expect(html).toContain('>—<')   // a frame stamped before the connection
    ov.renderList()
    document.querySelector<HTMLElement>('#ov-list .ov-row[data-id="1"]')!.click()
    ov.renderList()
    document.querySelector<HTMLElement>('#ov-dock .ov-copy-tab-btn')!.click()
    expect(writeText.mock.calls[0][0]).toContain('[recv +1.24s] hello')
  })
})

describe('HAR export survives forged rows (#17)', () => {
  let blobs: Blob[]
  beforeEach(() => {
    blobs = []
    Object.assign(URL, {
      createObjectURL: vi.fn((b: Blob) => { blobs.push(b); return 'blob:har' }),
      revokeObjectURL: vi.fn(),
    })
  })

  it('exports every row even when one has an out-of-range ts, a BigInt ms and junk headers', async () => {
    post(req({ id: 1, url: 'https://a.test/ok', ts: 1_700_000_000_000, ms: 50 }))
    post(req({ id: 2, url: 'https://a.test/bad-ts', ts: 9e15 }))
    post(req({ id: 3, url: 'https://a.test/bigint', ms: 10n }))
    post(req({ id: 4, url: 'https://a.test/headers', reqHeaders: 'nope', resHeaders: [['a', 1], 'x'], reqBody: 5 }))
    expect(() => sendToOverlay({ action: 'export-har' })).not.toThrow()
    expect(blobs).toHaveLength(1)
    const har = JSON.parse(await blobs[0].text())
    const urls = har.log.entries.map((e: { request: { url: string } }) => e.request.url)
    expect(urls).toEqual(['https://a.test/ok', 'https://a.test/bad-ts', 'https://a.test/bigint', 'https://a.test/headers'])
    expect(har.log.entries[0].startedDateTime).toBe(new Date(1_700_000_000_000).toISOString())
    expect(har.log.entries[2].time).toBe(0)
    expect(har.log.entries[3].response.headers).toEqual([{ name: 'a', value: '1' }])
  })
})
