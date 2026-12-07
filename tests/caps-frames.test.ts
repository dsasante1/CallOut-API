// From the final check on fix/deferred-lows (caps and frame offsets).
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { loadOverlay, activateOverlay, sendToOverlay, req, type OverlayApi } from './harness'

let ov: OverlayApi
const post = (msg: Record<string, unknown>) => ov.handleOverlayMessage({ __apiOverlay: true, ...msg })
const runtimeSend = () => (globalThis as unknown as { chrome: { runtime: { sendMessage: ReturnType<typeof vi.fn> } } }).chrome.runtime.sendMessage
const SESSION_QUOTA = 10 * 1024 * 1024

beforeEach(async () => {
  ov = loadOverlay()
  await activateOverlay()
})

describe('page-supplied frames and header lists are capped', () => {
  it('caps a forged frame body like the hook does (MAX_WS_BODY_BYTES 10K)', () => {
    post(req({ id: 1, kind: 'ws', method: 'WS', status: 101 }))
    post({ __wsMsg: true, wsId: 1, dir: 'recv', body: 'x'.repeat(1_000_000), ts: 1_700_000_000_001 })
    expect(ov.requests.get(1).messages[0].body.length).toBeLessThanOrEqual(10_000)
  })

  it('keeps a forged row with maxed-out header lists well under the storage.session quota', async () => {
    const big = Array.from({ length: 500 }, (_, i) => ['h' + i, 'v'.repeat(16_384)])
    post(req({ id: 1, reqHeaders: big, resHeaders: big }))
    await new Promise(r => setTimeout(r, 400))   // PRESERVE_DEBOUNCE_MS
    const call = runtimeSend().mock.calls.find(c => (c[0] as { action: string }).action === 'ov-preserve')
    expect(call).toBeTruthy()
    expect(JSON.stringify(call![0]).length).toBeLessThan(SESSION_QUOTA / 10)
  })
})


describe('frame offsets on restored rows', () => {
  it('a restored SSE row keeps ts, so offsets still read as time since connect', async () => {
    const t0 = 1_700_000_000_000
    ov = loadOverlay({ replies: { 'ov-get-preserved': { ok: true, reqs: [
      req({ id: 5, kind: 'sse', method: 'GET', status: 200, ts: t0, messages: [{ dir: 'recv', body: '[tick] 1', ts: t0 + 2500 }] }),
    ] } } })
    await activateOverlay()
    const row = [...ov.requests.values()].find((r: { kind: string }) => r.kind === 'sse')
    expect(row.id).toBeLessThan(0)
    expect(ov.detailPanelHtml(row)).toContain('+2.50s')
  })
})
