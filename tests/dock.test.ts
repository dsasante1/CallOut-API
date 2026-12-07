import { describe, it, expect, beforeEach, vi } from 'vitest'
import { loadOverlay, activateOverlay, sendToOverlay, req, type OverlayApi } from './harness'

// setDockState (complexity 26), refreshClusterBadge (17) and the list click
// delegate (43) are the remaining S3776 findings that need behavioural cover.

let ov: OverlayApi

const seed = (...rows: Array<Record<string, unknown>>) => {
  for (const r of rows) ov.handleOverlayMessage({ __apiOverlay: true, ...r })
  ov.renderList()
}

const panel = () => document.getElementById('ov-panel')
const pill = () => document.getElementById('ov-pill')

beforeEach(async () => {
  ov = loadOverlay()
  await activateOverlay()
})

describe('setDockState', () => {
  it('starts docked as a panel', () => {
    expect(panel()).not.toBeNull()
    expect(pill()).toBeNull()
  })

  it('collapses the panel into a pill and hides the panel', () => {
    ov.setDockState('pill')
    expect(pill()).not.toBeNull()
    expect(panel()?.style.display).toBe('none')
  })

  it('expands the pill back into a panel and removes the pill', () => {
    ov.setDockState('pill')
    ov.setDockState('panel')
    expect(pill()).toBeNull()
    expect(panel()?.style.display).toBe('flex')
  })

  it('hides both surfaces in the hidden state', () => {
    ov.setDockState('hidden')
    expect(panel()?.style.display).toBe('none')
    expect(pill()).toBeNull()
  })

  it('is a no-op when the state is unchanged', () => {
    const before = panel()
    ov.setDockState('panel')
    expect(panel()).toBe(before)
  })

  it('persists the dock state', () => {
    ov.setDockState('pill')
    expect(chrome.storage.local.set).toHaveBeenCalledWith(
      expect.objectContaining({ ovDockState: 'pill' }),
    )
  })

  it('renders request counts into the pill', () => {
    seed(req({ id: 1, status: 200 }), req({ id: 2, status: 500 }))
    ov.setDockState('pill')
    const text = (pill()?.textContent ?? '').replace(/\s+/g, ' ')
    expect(text).toContain('2 req')
    expect(pill()?.querySelector('.ov-pill-err')?.textContent).toBe('1')
    // One bar per recent request, error-coloured where the call failed.
    expect(pill()?.querySelectorAll('.ov-pill-tick')).toHaveLength(2)
    expect(pill()?.querySelectorAll('.ov-pill-tick.err')).toHaveLength(1)
  })
})

describe('list click delegation', () => {
  it('expands a row on click and collapses it on a second click', () => {
    seed(req({ id: 1, resBody: '{"a":1}' }))
    const row = document.querySelector<HTMLElement>('#ov-list .ov-row')!
    row.click()
    // the click schedules an async re-render; force it for a deterministic DOM
    ov.renderList()
    expect(ov.expandedIds.has(1)).toBe(true)
    expect(document.querySelector('.ov-detail')).not.toBeNull()

    document.querySelector<HTMLElement>('#ov-list .ov-row')!.click()
    ov.renderList()
    expect(ov.expandedIds.has(1)).toBe(false)
    expect(document.querySelector('.ov-detail')).toBeNull()
  })

  it('toggles a pin without expanding the row', () => {
    seed(req({ id: 1 }))
    document.querySelector<HTMLButtonElement>('.ov-pin-btn')!.click()
    expect(ov.pinnedIds.has(1)).toBe(true)
    expect(ov.expandedIds.has(1)).toBe(false)

    document.querySelector<HTMLButtonElement>('.ov-pin-btn')!.click()
    expect(ov.pinnedIds.has(1)).toBe(false)
  })

  it('switches the detail tab without collapsing the row', () => {
    seed(req({ id: 1, resBody: '{"a":1}', reqBody: 'x=1' }))
    document.querySelector<HTMLElement>('#ov-list .ov-row')!.click()
    ov.renderList()
    const requestTab = [...document.querySelectorAll<HTMLElement>('.ov-tab')]
      .find(t => t.dataset.tab === 'request')!
    requestTab.click()
    ov.renderList()
    expect(ov.expandedIds.has(1)).toBe(true)
    const active = document.querySelector<HTMLElement>('.ov-tab-active')
    expect(active?.dataset.tab).toBe('request')
  })

  it('ignores clicks on the list background', () => {
    seed(req({ id: 1 }))
    document.getElementById('ov-list')!.click()
    expect(ov.expandedIds.size).toBe(0)
  })
})

describe('docked inspector', () => {
  const dock = () => document.getElementById('ov-dock')

  const openRow = (id: number) => {
    document.querySelector<HTMLElement>(`#ov-list .ov-row[data-id="${id}"]`)!.click()
    ov.renderList()
  }

  it('renders the detail in the dock, not inside the row', () => {
    seed(req({ id: 1, resBody: '{"a":1}' }))
    openRow(1)
    const detail = document.querySelector('.ov-detail')!
    expect(dock()?.contains(detail)).toBe(true)
    expect(document.querySelector('#ov-list .ov-detail')).toBeNull()
  })

  it('hides the dock until something is selected, and again once closed', () => {
    seed(req({ id: 1, resBody: '{"a":1}' }))
    expect(dock()?.hasAttribute('hidden')).toBe(true)

    openRow(1)
    expect(dock()?.hasAttribute('hidden')).toBe(false)

    document.querySelector<HTMLButtonElement>('.ov-dh-close')!.click()
    ov.renderList()
    expect(ov.expandedIds.size).toBe(0)
    expect(dock()?.hasAttribute('hidden')).toBe(true)
  })

  it('opens one request at a time', () => {
    seed(req({ id: 1 }), req({ id: 2 }))
    openRow(1)
    openRow(2)
    expect([...ov.expandedIds]).toEqual([2])
    expect(document.querySelectorAll('.ov-detail')).toHaveLength(1)
  })

  it('names the triggering element in the detail head', () => {
    seed(req({ id: 1, element: { selector: '#buy', label: 'button.buy' } }))
    openRow(1)
    const trigger = document.querySelector<HTMLElement>('.ov-dh-trigger')!
    expect(trigger.textContent).toContain('triggered by')
    expect(trigger.textContent).toContain('button.buy')
    expect(trigger.dataset.sel).toBe('%23buy')
  })

  it('reports only measured timings, never a fabricated phase breakdown', () => {
    seed(req({ id: 1, ms: 88, kind: 'fetch' }))
    openRow(1)
    const timingTab = [...document.querySelectorAll<HTMLElement>('.ov-tab')]
      .find(t => t.dataset.tab === 'timing')!
    timingTab.click()
    ov.renderList()

    const pane = document.querySelector('#ov-dock .ov-panel')!
    expect(pane.textContent).toContain('88ms')
    // DNS / TCP / download cannot be seen from the page, so they must not appear
    // at all — a plausible-looking constant is worse than an absent row.
    for (const phase of ['DNS', 'TCP', 'TTFB', 'Download']) {
      expect(pane.textContent, phase).not.toContain(phase)
    }
  })

  // Timing rows are placed relative to this document's load, so build their
  // timestamps off jsdom's timeOrigin rather than a fixed epoch.
  // Rows must not start in the future (the pane treats that as forged).
  const loadT0 = () => Date.now() - 30_000
  const showTiming = (id: number) => {
    openRow(id)
    const timingTab = [...document.querySelectorAll<HTMLElement>('.ov-tab')]
      .find(t => t.dataset.tab === 'timing')!
    timingTab.click()
    ov.renderList()
    return document.querySelector('#ov-dock .ov-panel')!
  }
  let replies: Record<string, unknown> = {}
  const withPreserved = async (reqs: Array<Record<string, unknown>>) => {
    replies = { 'ov-get-preserved': { ok: true, reqs } }
    ov = loadOverlay({ replies })
    await activateOverlay()
  }
  // Same-document re-activation: the worker hands this document's own captures
  // back (token and all), and hydrate re-keys them to negative ids.
  const reactivate = async () => {
    replies['ov-get-preserved'] = { ok: true, reqs: [...ov.requests.values()].map(r => ({ ...r })) }
    sendToOverlay({ action: 'deactivate' })
    await activateOverlay()
  }

  it('places the request on a session swimlane and against the slowest capture', () => {
    const t0 = loadT0()
    seed(
      req({ id: 1, ts: t0, ms: 100 }),
      req({ id: 2, ts: t0 + 500, ms: 250 }),
      req({ id: 3, ts: t0 + 900, ms: 100 }),
    )
    const pane = showTiming(2)
    // Window is t0 … t0+1000: one tick per other request, this one highlighted.
    expect(pane.querySelectorAll('.ov-tm-tick')).toHaveLength(2)
    const self = pane.querySelector<HTMLElement>('.ov-tm-self')!
    expect(self.style.left).toBe('50%')
    expect(self.style.width).toBe('25%')
    expect(pane.textContent).toContain('3 requests')
    // Request 2 is the slowest, so the duration bar is full and says so.
    expect(pane.querySelector<HTMLElement>('.ov-tm-dur-bar')!.style.width).toBe('100%')
    expect(pane.textContent).toContain('slowest in set')
  })

  it('scopes the swimlane to the current page load, not rows restored from earlier pages', async () => {
    const t0 = loadT0()
    await withPreserved([
      req({ id: 1, url: 'https://a.test/old-1', ts: t0 - 600_000, ms: 50 }),
      req({ id: 2, url: 'https://a.test/old-2', ts: t0 - 590_000, ms: 50 }),
    ])
    seed(
      req({ id: 1, ts: t0, ms: 100 }),
      req({ id: 2, ts: t0 + 500, ms: 250 }),
      req({ id: 3, ts: t0 + 900, ms: 100 }),
    )
    // A live row: the 10-minute-old restored rows would otherwise shrink the
    // window to ~600s and push this request into the last 0.2%.
    let pane = showTiming(2)
    expect(pane.textContent).toContain('Position in this page · 3 requests')
    expect(pane.querySelectorAll('.ov-tm-tick')).toHaveLength(2)
    expect(pane.querySelector<HTMLElement>('.ov-tm-self')!.style.left).toBe('50%')

    // A restored row is compared with the other restored rows only.
    const restoredId = [...ov.requests.keys()].find(id => id < 0)!
    pane = showTiming(restoredId)
    expect(pane.textContent).toContain('Position in an earlier page · 2 requests')
    expect(pane.querySelectorAll('.ov-tm-tick')).toHaveLength(1)
  })

  it('keeps this load\'s own rows on "this page" after a same-document re-activation', async () => {
    // Re-activating re-hydrates this document's captures under negative ids;
    // their load token still matches, so they still belong to this page.
    const t0 = loadT0()
    await withPreserved([])
    seed(req({ id: 1, url: 'https://a.test/early', ts: t0, ms: 100 }))
    await reactivate()
    seed(req({ id: 2, ts: t0 + 500, ms: 100 }))
    const restoredId = [...ov.requests.keys()].find(id => id < 0)!
    const pane = showTiming(restoredId)
    expect(pane.textContent).toContain('Position in this page · 2 requests')
  })

  it('keeps navigation rows in their own swimlane, never matched to a page load', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const origin = Math.round(performance.timeOrigin)
    await withPreserved([
      // This document's load: starts just before timeOrigin (redirect hop).
      req({ id: 1e12 + 64, kind: 'nav', url: 'https://a.test/now', ts: origin - 500, ms: 300 }),
      // An earlier page's load in the same tab, ten minutes ago.
      req({ id: 1e12 + 32, kind: 'nav', url: 'https://a.test/before', ts: origin - 600_000, ms: 300 }),
    ])
    seed(req({ id: 1, ts: origin + 1000, ms: 100 }))
    expect(showTiming(1).textContent).toContain('Position in this page · 1 request')
    const pane = showTiming(1e12 + 64)
    expect(pane.textContent).toContain('Position in this tab\'s navigations · 2 navigations')
    expect(pane.textContent).toContain('relative to this tab\'s navigations')
    document.querySelector<HTMLElement>('#ov-dock .ov-copy-tab-btn')!.click()
    expect(writeText.mock.calls[0][0]).toContain('· 2 navigations in this tab')
  })

  it('does not take a cancelled navigation for this page\'s load', async () => {
    // A double click / re-submit / quick double reload: the first navigation is
    // cancelled just before the one that loaded this document.
    const origin = Math.round(performance.timeOrigin)
    await withPreserved([
      req({ id: 1e12 + 32, kind: 'nav', url: 'https://a.test/now', ts: origin - 900, ms: undefined, status: 'error' }),
      req({ id: 1e12 + 64, kind: 'nav', url: 'https://a.test/now', ts: origin - 400, ms: 300 }),
    ])
    seed(req({ id: 1, ts: origin + 1000, ms: 100 }), req({ id: 2, ts: origin + 1500, ms: 50 }))
    // This page's requests are compared with each other only…
    expect(showTiming(1).textContent).toContain('Position in this page · 2 requests')
    // …and the load that succeeded is not pushed off to "an earlier page".
    const pane = showTiming(1e12 + 64)
    expect(pane.textContent).not.toContain('earlier page')
    expect(pane.textContent).toContain('2 navigations')
  })

  it('never ranks a request against a WebSocket\'s connection lifetime', () => {
    const t0 = loadT0()
    seed(
      req({ id: 1, kind: 'ws', url: 'wss://a.test/live', ts: t0, ms: 300_000, status: 101 }),
      req({ id: 2, ts: t0 + 100, ms: 180 }),
    )
    const pane = showTiming(2)
    expect(pane.textContent).toContain('1 request')
    expect(pane.textContent).toContain('slowest in set')
    expect(pane.textContent).not.toContain('300.00s')
  })

  it('draws an in-flight request up to now instead of as an instant', () => {
    const now = loadT0() + 5000
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      seed(
        req({ id: 1, ts: now - 1000, ms: 100 }),
        req({ id: 2, ts: now - 750, ms: undefined, status: 'pending' }),
      )
      const self = showTiming(2).querySelector<HTMLElement>('.ov-tm-self')!
      // Window is now-1000 … now; the pending row has waited 750ms of it.
      expect(self.style.left).toBe('25%')
      expect(self.style.width).toBe('75%')
      expect(self.classList.contains('ov-tm-self-pending')).toBe(true)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('does not invent a duration for a restored request that never completed', async () => {
    const t0 = loadT0()
    await withPreserved([
      req({ id: 1, url: 'https://a.test/abandoned', ts: t0 - 600_000, ms: undefined, status: 'pending' }),
      req({ id: 2, url: 'https://a.test/done', ts: t0 - 599_000, ms: 50 }),
    ])
    const abandoned = [...ov.requests.values()].find(r => r.url.endsWith('/abandoned'))!
    const pane = showTiming(abandoned.id)
    expect(pane.textContent).toContain('no response recorded')
    expect(pane.textContent).not.toContain('measuring')
    expect(pane.querySelector('.ov-tm-self-pending')).toBeNull()
    // The axis spans the two restored rows (~1s), not the ten minutes since.
    expect(pane.querySelector('.ov-tm-axis')!.textContent).not.toMatch(/\d{3}\.\d+s/)
  })

  it('ignores a forged row with non-finite timing instead of collapsing the lane', () => {
    const t0 = loadT0()
    seed(
      req({ id: 1, ts: t0, ms: 100 }),
      req({ id: 2, ts: t0 + 500, ms: 500 }),
      req({ id: 3, ts: t0 + 200, ms: Infinity }),
    )
    const pane = showTiming(2)
    expect(pane.textContent).toContain('2 requests')
    expect(pane.textContent).not.toContain('Infinity')
    expect(pane.querySelector<HTMLElement>('.ov-tm-self')!.style.left).toBe('50%')
  })

  it('copies the timing tab as text, scoped like the pane, without throwing on a forged ts', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const t0 = loadT0()
    // An earlier page's slower request and a long-lived socket must not count.
    await withPreserved([req({ id: 1, url: 'https://a.test/old', ts: t0 - 600_000, ms: 5000 })])
    seed(
      req({ id: 1, ts: t0, ms: 100 }),
      req({ id: 2, ts: t0 + 500, ms: 400 }),
      req({ id: 3, ts: 9e15, ms: 10 }),
      req({ id: 4, kind: 'ws', url: 'wss://a.test/live', ts: t0, ms: 300_000, status: 101 }),
    )
    showTiming(1)
    document.querySelector<HTMLElement>('#ov-dock .ov-copy-tab-btn')!.click()
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('Relative:  25% of slowest (400ms) · 2 on this page')

    showTiming(3)
    document.querySelector<HTMLElement>('#ov-dock .ov-copy-tab-btn')!.click()
    expect(writeText.mock.calls[1][0]).toContain('Started:  —')
  })

  it('shows a restored pending row from this same document as never completed', async () => {
    // Re-activation re-keys this document's rows negative; hook updates go to
    // the positive id, so the restored pending copy can never finish.
    const t0 = loadT0()
    await withPreserved([])
    seed(req({ id: 1, url: 'https://a.test/rekeyed', ts: t0, ms: undefined, status: 'pending' }))
    await reactivate()
    seed(req({ id: 2, ts: t0 + 500, ms: 100 }))
    const rekeyed = [...ov.requests.values()].find(r => r.url.endsWith('/rekeyed'))!
    const pane = showTiming(rekeyed.id)
    expect(pane.textContent).toContain('Position in this page')
    expect(pane.textContent).toContain('no response recorded')
    expect(pane.querySelector('.ov-tm-self-pending')).toBeNull()
  })

  it('keeps the highlight visible when the request sits at the right edge of the lane', async () => {
    const t0 = loadT0()
    await withPreserved([
      req({ id: 1, url: 'https://a.test/done', ts: t0 - 600_000, ms: 500 }),
      req({ id: 2, url: 'https://a.test/abandoned', ts: t0 - 599_000, ms: undefined, status: 'pending' }),
    ])
    const abandoned = [...ov.requests.values()].find(r => r.url.endsWith('/abandoned'))!
    const self = showTiming(abandoned.id).querySelector<HTMLElement>('.ov-tm-self')!
    // Starts at the window's end with no ms: pulled back by its own 1% width.
    expect(self.style.left).toBe('99%')
    expect(self.style.width).toBe('1%')
  })

  it('treats the current document\'s nav row as loading while the worker still updates it', () => {
    const origin = Math.round(performance.timeOrigin)
    sendToOverlay({ action: 'ov-nav', value: req({ id: 1e12 + 96, kind: 'nav', url: 'https://a.test/slow', ts: origin - 100, ms: undefined, status: 'pending' }) })
    ov.renderList()
    const pane = showTiming(1e12 + 96)
    expect(pane.textContent).toContain('measuring…')
    expect(pane.textContent).not.toContain('no response recorded')
  })

  it('shows a dash, not "Infinitys", for a forged row\'s own duration', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    seed(req({ id: 1, ts: loadT0(), ms: Infinity }))
    const pane = showTiming(1)
    expect(pane.textContent).not.toContain('Infinity')
    document.querySelector<HTMLElement>('#ov-dock .ov-copy-tab-btn')!.click()
    expect(writeText.mock.calls[0][0]).toContain('Duration: —')
  })

  it('keeps a restored row from another document out of "this page" even if its clock ran ahead', async () => {
    // A page that patched Date.now() forward stamps rows that look current by
    // time; only the load token decides.
    await withPreserved([req({ id: 1, url: 'https://a.test/ahead', ts: Date.now() - 1000, ms: 50, loadToken: 'other-doc' })])
    seed(req({ id: 1, ts: Date.now() - 2000, ms: 100 }))
    expect(showTiming(1).textContent).toContain('Position in this page · 1 request')
  })

  it('ignores forged rows that start or end in the future instead of collapsing the lane', () => {
    const t0 = loadT0()
    seed(
      req({ id: 1, ts: t0, ms: 100 }),
      req({ id: 2, ts: t0 + 500, ms: 500 }),
      req({ id: 3, ts: Date.now() + 1e12, ms: 10 }),
      req({ id: 4, ts: t0, ms: 1e13 }),
    )
    const pane = showTiming(2)
    expect(pane.textContent).toContain('2 requests')
    expect(pane.querySelector<HTMLElement>('.ov-tm-self')!.style.left).toBe('50%')
    expect(pane.textContent).toContain('slowest in set')
  })

  it('gives each earlier page its own window', async () => {
    const t0 = loadT0()
    await withPreserved([
      req({ id: 1e12 + 32, kind: 'nav', url: 'https://a.test/first', ts: t0 - 600_100, ms: 80 }),
      req({ id: 1, url: 'https://a.test/first-1', ts: t0 - 600_000, ms: 50, loadToken: 'doc-a' }),
      req({ id: 2, url: 'https://a.test/first-2', ts: t0 - 599_500, ms: 50, loadToken: 'doc-a' }),
      req({ id: 1, url: 'https://a.test/second-1', ts: t0 - 60_000, ms: 50, loadToken: 'doc-b' }),
    ])
    const first = [...ov.requests.values()].find(r => r.url.endsWith('/first-2'))!
    let pane = showTiming(first.id)
    // doc-a's two requests; doc-b and the nav row (its own swimlane) stay out.
    expect(pane.textContent).toContain('Position in an earlier page · 2 requests')
    const second = [...ov.requests.values()].find(r => r.url.endsWith('/second-1'))!
    pane = showTiming(second.id)
    expect(pane.textContent).toContain('Position in an earlier page · 1 request')
  })

  it('ranks event streams by connect time, not by how long they stayed open', () => {
    // (WebSocket rows have no timing tab; SSE rows do, and share the logic.)
    const t0 = loadT0()
    const sse = (over: Record<string, unknown>) => req({ kind: 'sse', url: 'https://a.test/events', ts: t0, ...over })
    seed(sse({ id: 1, status: 'pending', ms: undefined }))
    seed(sse({ id: 1, status: 200, ms: 80 }))
    seed(sse({ id: 1, status: 'closed', ms: 300_000 }))
    seed(sse({ id: 2, ts: t0 + 1000, status: 200, ms: 40 }))
    const pane = showTiming(2)
    expect(pane.textContent).toContain('Connect time')
    expect(pane.textContent).toContain('slowest: 80ms')
    expect(pane.textContent).not.toContain('300.00s')
  })

  it('keeps an in-flight bar growing on a quiet page and stops once it completes', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let now = loadT0() + 5000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      seed(
        req({ id: 1, ts: now - 1000, ms: 100 }),
        req({ id: 2, ts: now - 500, ms: undefined, status: 'pending' }),
      )
      const before = showTiming(2).querySelector<HTMLElement>('.ov-tm-self')!.style.width
      now += 1500
      vi.advanceTimersByTime(1000)   // no traffic: only the ticker redraws
      const after = document.querySelector<HTMLElement>('#ov-dock .ov-tm-self')!.style.width
      expect(parseFloat(after)).toBeGreaterThan(parseFloat(before))
      expect(vi.getTimerCount()).toBe(1)

      seed(req({ id: 2, ts: now - 2000, ms: 1900, status: 200 }))
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      nowSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('keeps the timing pane in place while the in-flight bar ticks, so a text selection survives', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let now = loadT0() + 5000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      seed(
        req({ id: 1, ts: now - 1000, ms: 100 }),
        req({ id: 2, ts: now - 500, ms: undefined, status: 'pending' }),
      )
      const pane = showTiming(2)
      const summary = pane.querySelector('.ov-tm-summary')!
      const before = pane.querySelector<HTMLElement>('.ov-tm-self')!.style.width
      now += 1500
      vi.advanceTimersByTime(1000)
      // Same nodes (a rebuild would detach them and drop any selection in them)…
      expect(document.querySelector('#ov-dock .ov-panel')).toBe(pane)
      expect(summary.isConnected).toBe(true)
      // …but the bar still grew.
      const after = pane.querySelector<HTMLElement>('.ov-tm-self')!.style.width
      expect(parseFloat(after)).toBeGreaterThan(parseFloat(before))
    } finally {
      nowSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('does not let a page message move its rows out of "this page" by forging a load token', () => {
    const t0 = loadT0()
    seed(req({ id: 1, ts: t0, ms: 100 }))
    seed(req({ id: 1, ts: t0, ms: 100, loadToken: 'forged' }))            // update
    seed(req({ id: 2, ts: t0 + 200, ms: 50, loadToken: 'forged' }))       // insert
    expect(showTiming(1).textContent).toContain('Position in this page · 2 requests')
  })

  it('ignores a forged connect time on a stream', () => {
    const t0 = loadT0()
    const sse = (over: Record<string, unknown>) => req({ kind: 'sse', url: 'https://a.test/e', ts: t0, ...over })
    // Plausible enough to pass the sanity bounds: only the guard stops it.
    seed(sse({ id: 1, status: 200, ms: 40, connectMs: 5000 }))
    seed(sse({ id: 2, ts: t0 + 100, status: 200, ms: 80 }))
    seed(sse({ id: 2, ts: t0 + 100, status: 200, ms: 80, connectMs: 1 }))
    const pane = showTiming(2)
    expect(pane.textContent).toContain('slowest in set')
    expect(pane.textContent).not.toContain('5.00s')
  })

  it('ignores a current-page row stamped before this document started', () => {
    const t0 = loadT0()
    seed(
      req({ id: 1, ts: t0, ms: 100 }),
      req({ id: 2, ts: t0 + 500, ms: 500 }),
      req({ id: 3, ts: 1, ms: 10 }),
    )
    const pane = showTiming(2)
    expect(pane.textContent).toContain('2 requests')
    expect(pane.querySelector<HTMLElement>('.ov-tm-self')!.style.left).toBe('50%')
  })

  it('keeps showing earlier rows after the system clock steps back', async () => {
    const t0 = loadT0()
    seed(req({ id: 1, ts: t0, ms: 100 }), req({ id: 2, ts: t0 + 500, ms: 500 }))
    const real = Date.now()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(real - 3_600_000)   // clock back 1h
    try {
      expect(showTiming(2).textContent).toContain('Position in this page · 2 requests')
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('stops treating a nav row as loading after a back/forward-cache restore', () => {
    const origin = Math.round(performance.timeOrigin)
    // This document's own load, then the next document's navigation, pushed
    // here before that document committed.
    sendToOverlay({ action: 'ov-nav', value: req({ id: 1e12 + 64, kind: 'nav', url: 'https://a.test/now', ts: origin - 100, ms: 200 }) })
    sendToOverlay({ action: 'ov-nav', value: req({ id: 1e12 + 96, kind: 'nav', url: 'https://a.test/next', ts: origin + 8000, ms: undefined, status: 'pending' }) })
    const shown = new Event('pageshow') as Event & { persisted: boolean }
    Object.defineProperty(shown, 'persisted', { value: true })
    window.dispatchEvent(shown)
    ov.renderList()
    const pane = showTiming(1e12 + 96)
    expect(pane.textContent).toContain('no response recorded')
    expect(pane.textContent).not.toContain('measuring')
    expect(pane.querySelector('.ov-tm-self-pending')).toBeNull()
  })

  it('keeps showing new rows on this page after the system clock steps back', () => {
    const t0 = loadT0()
    seed(req({ id: 1, ts: t0, ms: 100 }))
    const stepped = Date.now() - 3_600_000   // clock back 1h, after the page loaded
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(stepped)
    try {
      // The hook stamps new rows on the stepped clock: an hour "before" the page.
      seed(req({ id: 2, ts: stepped - 500, ms: 200 }))
      const pane = showTiming(2)
      expect(pane.textContent).toContain('started')
      expect(pane.textContent).not.toMatch(/started —/)
      expect(pane.querySelector('.ov-tm-self')).not.toBeNull()
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('picks up a navigation that finished while the page sat in the back/forward cache', async () => {
    await withPreserved([])
    const origin = Math.round(performance.timeOrigin)
    const next = req({ id: 1e12 + 96, kind: 'nav', url: 'https://a.test/next', ts: origin + 8000, ms: undefined, status: 'pending' })
    sendToOverlay({ action: 'ov-nav', value: next })
    // Meanwhile the worker finished that load and saved it.
    replies['ov-get-preserved'] = { ok: true, reqs: [{ ...next, status: 200, ms: 300 }] }
    const shown = new Event('pageshow') as Event & { persisted: boolean }
    Object.defineProperty(shown, 'persisted', { value: true })
    window.dispatchEvent(shown)
    ov.renderList()
    const pane = showTiming(1e12 + 96)
    expect(pane.textContent).toContain('300ms')
    expect(pane.textContent).not.toContain('no response recorded')
  })

  it('does not let a replayed older push turn a finished navigation back into loading', async () => {
    const origin = Math.round(performance.timeOrigin)
    const nav = req({ id: 1e12 + 64, kind: 'nav', url: 'https://a.test/now', ts: origin - 100 })
    // The store already has the finished row; the older pending push waited in
    // the pre-activation buffer and replays after hydrate.
    replies = { 'ov-get-preserved': { ok: true, reqs: [{ ...nav, status: 200, ms: 250 }] } }
    ov = loadOverlay({ replies })
    sendToOverlay({ action: 'ov-nav', value: { ...nav, status: 'pending', ms: undefined } })
    await activateOverlay()
    const pane = showTiming(1e12 + 64)
    expect(pane.textContent).toContain('250ms')
    expect(pane.textContent).not.toContain('measuring')
  })

  it('shows a reconnecting event stream\'s known connect time', () => {
    const t0 = loadT0()
    const sse = (over: Record<string, unknown>) => req({ kind: 'sse', url: 'https://a.test/e', ts: t0, ...over })
    seed(sse({ id: 1, status: 200, ms: 80 }))
    seed(sse({ id: 1, status: 'pending', ms: 25_000 }))    // server down, browser retrying
    const pane = showTiming(1)
    expect(pane.textContent).toContain('reconnecting…')
    expect(pane.textContent).toContain('Connect time')
    expect(pane.textContent).toContain('80ms')
    expect(pane.textContent).not.toContain('no response recorded')
  })

  // Suspend/resume (or a forward clock step): Date.now() jumps, performance.now()
  // does not, so a fresh document-start estimate moves later than the page.
  it('keeps an event stream opened before a suspend on the lane when it closes after resume', () => {
    const t0 = Date.now() - 5_000
    seed(req({ id: 1, ts: t0, ms: 100 }))
    seed(req({ id: 2, kind: 'sse', url: 'https://a.test/e', ts: t0 + 200, status: 200, ms: 50 }))
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000)   // 10 min asleep
    try {
      seed(req({ id: 2, kind: 'sse', url: 'https://a.test/e', ts: t0 + 200, status: 'closed', ms: 600_000 }))
      const pane = showTiming(2)
      expect(pane.textContent).not.toMatch(/started —/)
      expect(pane.querySelector('.ov-tm-self')).not.toBeNull()
    } finally { spy.mockRestore() }
  })

  it('keeps a fetch that was in flight across a suspend on the lane', () => {
    const t0 = Date.now() - 5_000
    seed(req({ id: 1, ts: t0, ms: 100 }))
    seed(req({ id: 2, ts: t0 + 200, status: 'pending', ms: undefined }))   // long poll
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000)
    try {
      seed(req({ id: 2, ts: t0 + 200, status: 200, ms: 900 }))
      expect(showTiming(1).textContent).toContain('2 requests')
    } finally { spy.mockRestore() }
  })

  it('keeps a completed row on the lane when a read report arrives after a suspend', () => {
    const t0 = Date.now() - 5_000
    seed(req({ id: 1, ts: t0, ms: 100 }), req({ id: 2, ts: t0 + 200, ms: 100 }))
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_000)
    try {
      ov.handleOverlayMessage({ __apiOverlay: true, id: 2, readTs: 12345 })
      expect(showTiming(1).textContent).toContain('2 requests')
    } finally { spy.mockRestore() }
  })

  it('keeps an in-flight request visible when it completes after the clock steps back', () => {
    const t0 = Date.now() - 5_000
    seed(req({ id: 1, ts: t0, ms: 100 }))
    seed(req({ id: 2, ts: t0 + 200, status: 'pending', ms: undefined }))
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 3_600_000)   // NTP step back 1h
    try {
      seed(req({ id: 2, ts: t0 + 200, status: 200, ms: 300 }))
      const pane = showTiming(2)
      expect(pane.textContent).not.toMatch(/started —/)
      expect(pane.textContent).toContain('2 requests')
    } finally { spy.mockRestore() }
  })

  it('does not let a page message widen a row\'s timing bounds', () => {
    const t0 = loadT0()
    seed(req({ id: 1, ts: t0, ms: 100 }), req({ id: 2, ts: t0 + 500, ms: 500 }))
    // Insert and update both carry forged bounds that would admit a far-future row.
    seed(req({ id: 3, ts: Date.now() + 1e9, ms: 10, seenAt: 9e15 }))
    seed(req({ id: 2, ts: t0 + 500, ms: 500, seenAt: 9e15, seenDocStart: 1 }))
    const pane = showTiming(2)
    expect(pane.textContent).toContain('2 requests')
    expect(ov.requests.get(2)!.seenAt).toBeLessThan(9e15)
  })

  const restoreFromBfcache = () => {
    const shown = new Event('pageshow') as Event & { persisted: boolean }
    Object.defineProperty(shown, 'persisted', { value: true })
    window.dispatchEvent(shown)
  }
  const preservedAsks = (since: number) => {
    const send = chrome.runtime.sendMessage as unknown as { mock: { calls: unknown[][] } }
    return send.mock.calls.slice(since).filter(c => (c[0] as { action?: string })?.action === 'ov-get-preserved').length
  }
  const sendCalls = () => (chrome.runtime.sendMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls.length

  it('does not pull the tab log into a dormant page on a back/forward-cache restore', () => {
    ov = loadOverlay()   // never activated: host not on the allowlist
    const before = sendCalls()
    restoreFromBfcache()
    expect(preservedAsks(before)).toBe(0)
  })

  it('does not fetch the tab log on a back/forward-cache restore when no navigation is pending', () => {
    const origin = Math.round(performance.timeOrigin)
    sendToOverlay({ action: 'ov-nav', value: req({ id: 1e12 + 64, kind: 'nav', url: 'https://a.test/now', ts: origin - 100, ms: 200 }) })
    const before = sendCalls()
    restoreFromBfcache()
    expect(preservedAsks(before)).toBe(0)
  })

  it('does not draw a reconnecting event stream to now once it has connected', () => {
    const t0 = loadT0()
    const sse = (over: Record<string, unknown>) => req({ kind: 'sse', url: 'https://a.test/e', ts: t0, ...over })
    seed(sse({ id: 1, status: 200, ms: 80 }))
    seed(sse({ id: 1, status: 'pending', ms: 25_000 }))    // server down, browser retrying
    const pane = showTiming(1)
    expect(pane.querySelector('.ov-tm-self-pending')).toBeNull()
    expect(pane.textContent).not.toContain('measuring')
  })

  it('labels a stream\'s connect time in the copied timing text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const t0 = loadT0()
    const sse = (over: Record<string, unknown>) => req({ kind: 'sse', url: 'https://a.test/e', ts: t0, ...over })
    seed(sse({ id: 1, status: 200, ms: 80 }), sse({ id: 1, status: 'closed', ms: 300_000 }))
    seed(sse({ id: 2, ts: t0 + 100, status: 200, ms: 40 }))
    showTiming(1)
    document.querySelector<HTMLElement>('#ov-dock .ov-copy-tab-btn')!.click()
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('Connect:  80ms')
    expect(copied).toContain('Relative:  connect time, 100% of slowest (80ms)')
  })

  it('stops the in-flight ticker when the panel is collapsed or the overlay is deactivated', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      seed(req({ id: 1, ts: loadT0(), ms: undefined, status: 'pending' }))
      showTiming(1)
      expect(vi.getTimerCount()).toBe(1)
      ov.setDockState('pill')
      expect(vi.getTimerCount()).toBe(0)
      ov.setDockState('panel')
      ov.renderList()
      expect(vi.getTimerCount()).toBe(1)
      sendToOverlay({ action: 'deactivate' })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not draw a nav row buffered by a dormant page before a bfcache hide as loading after activation', async () => {
    ov = loadOverlay()   // dormant (deactivated / never activated)
    const origin = Math.round(performance.timeOrigin)
    // The worker pushes the next document's starting navigation before the hide.
    sendToOverlay({ action: 'ov-nav', value: req({ id: 1e12 + 7, kind: 'nav', url: 'https://a.test/next', ts: Date.now() - 2000, ms: undefined, status: 'pending' }) })
    const shown = new Event('pageshow') as Event & { persisted: boolean }
    Object.defineProperty(shown, 'persisted', { value: true })
    window.dispatchEvent(shown)
    await activateOverlay()   // store has no finished copy (cleared on the next page / trimmed)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      ov.renderList()
      const pane = showTiming(1e12 + 7)
      expect(pane.textContent).not.toContain('measuring')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('keeps the lane count in step with the bars when the tick runs while paused', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const t0 = loadT0()
      seed(req({ id: 1, ts: t0, ms: 100 }), req({ id: 3, ts: t0 + 50, ms: 100 }), req({ id: 2, ts: t0 + 500, ms: undefined, status: 'pending' }))
      const pane = showTiming(2)
      expect(pane.textContent).toContain('3 requests')
      sendToOverlay({ action: 'pause', value: true })
      // An update lands while paused (no render) and takes row 3 off the lane.
      ov.handleOverlayMessage({ __apiOverlay: true, id: 3, ts: Date.now() + 1e9, ms: 100 })
      vi.advanceTimersByTime(1000)
      const dockPane = document.querySelector('#ov-dock .ov-panel')!
      const ticks = dockPane.querySelectorAll('.ov-tm-tick').length
      expect(ticks).toBe(1)
      expect(dockPane.textContent).toContain('2 requests')
    } finally { vi.useRealTimers() }
  })

  it('marks a background request as unattributed', () => {
    seed(req({ id: 1, element: null }))
    openRow(1)
    const trigger = document.querySelector<HTMLElement>('.ov-dh-trigger')!
    expect(trigger.textContent).toContain('background')
    expect(trigger.dataset.sel).toBeUndefined()
  })
})

describe('view switching', () => {
  const clickView = (v: string) => {
    document.querySelector<HTMLElement>(`.ov-view[data-v="${v}"]`)!.click()
  }

  it('starts on the log with the log tab marked active', () => {
    seed(req({ id: 1 }))
    expect(document.querySelector('.ov-view.on')?.getAttribute('data-v')).toBe('log')
    expect(document.querySelectorAll('#ov-list .ov-row')).toHaveLength(1)
  })

  it('shows only pinned requests in the pinned view', () => {
    seed(req({ id: 1 }), req({ id: 2 }))
    document.querySelector<HTMLButtonElement>('.ov-row[data-id="2"] .ov-pin-btn')!.click()
    ov.renderList()

    clickView('pinned')
    const ids = [...document.querySelectorAll('#ov-list .ov-row')]
      .map(el => (el as HTMLElement).dataset.id)
    expect(ids).toEqual(['2'])
  })

  it('explains itself when nothing is pinned', () => {
    seed(req({ id: 1 }))
    clickView('pinned')
    expect(document.querySelector('#ov-list .ov-state-title')?.textContent).toBe('Nothing pinned')
  })

  it('offers the site map as a not-yet-built state with its tier legend', () => {
    seed(req({ id: 1 }))
    clickView('map')
    expect(document.querySelector('#ov-list .ov-state-title')?.textContent)
      .toBe('No site map built yet')
    expect(document.querySelectorAll('#ov-list .ov-tier')).toHaveLength(3)
    const build = document.querySelector<HTMLButtonElement>('#ov-build-map')!
    expect(build.disabled).toBe(false)
  })

  it('starts discovery when Build map is clicked, and offers a stop', () => {
    // Discovery fetches pages; fail them fast so the build unwinds on its own.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    seed(req({ id: 1 }))
    clickView('map')
    document.querySelector<HTMLButtonElement>('#ov-build-map')!.click()

    // smBuildMap flips into the building state synchronously, before it awaits.
    expect(document.querySelector('#ov-list .ov-sm-bar')).not.toBeNull()
    expect(document.querySelector('#ov-build-map')).toBeNull()
    expect(document.querySelector<HTMLElement>('.ov-sm-act[data-act="stop"]')).not.toBeNull()
  })

  it('keeps the request tally over the map until a build has started', () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    seed(req({ id: 1 }), req({ id: 2 }))
    expect(document.getElementById('ov-count')?.textContent).toBe('2/2')

    // Nothing discovered yet — a pages/endpoints tally would contradict the primer.
    clickView('map')
    expect(document.getElementById('ov-count')?.textContent).toBe('2/2')

    document.querySelector<HTMLButtonElement>('#ov-build-map')!.click()
    expect(document.getElementById('ov-count')?.textContent).toMatch(/^\d+p\/\d+e$/)
  })

  it('keeps the dock closed while the site map is showing', () => {
    seed(req({ id: 1, resBody: '{"a":1}' }))
    document.querySelector<HTMLElement>('#ov-list .ov-row')!.click()
    ov.renderList()
    expect(document.getElementById('ov-dock')?.hasAttribute('hidden')).toBe(false)

    clickView('map')
    expect(document.getElementById('ov-dock')?.hasAttribute('hidden')).toBe(true)
  })

  it('persists the selected view', () => {
    clickView('pinned')
    expect(chrome.storage.local.set).toHaveBeenCalledWith(
      expect.objectContaining({ ovView: 'pinned' }),
    )
  })
})

describe('toolbar', () => {
  it('keeps every capture control on the panel, not behind a menu', () => {
    for (const id of ['ov-pause', 'ov-clear', 'ov-theme', 'ov-export', 'ov-collapse']) {
      expect(document.getElementById(id), id).not.toBeNull()
    }
    expect(document.getElementById('ov-settings')).toBeNull()
  })

  it('shows all filter chips permanently', () => {
    expect(document.getElementById('ov-chips')?.hasAttribute('hidden')).toBe(false)
    expect(document.getElementById('ov-filters-btn')).toBeNull()
    expect(document.querySelectorAll('#ov-chips .ov-chip')).toHaveLength(12)
  })

  it('filters the log from a chip without any disclosure step', () => {
    seed(req({ id: 1, method: 'GET' }), req({ id: 2, method: 'POST' }))
    document.querySelector<HTMLButtonElement>('.ov-chip[data-m="POST"]')!.click()
    const ids = [...document.querySelectorAll('#ov-list .ov-row')]
      .map(el => (el as HTMLElement).dataset.id)
    expect(ids).toEqual(['2'])
  })
})

describe('search field', () => {
  const field = () => document.getElementById('ov-filter') as HTMLInputElement

  const type = (term: string) => {
    field().value = term
    field().dispatchEvent(new Event('input'))
    ov.renderList()
  }

  it('sits on its own row, visible without a disclosure', () => {
    expect(document.querySelector('#ov-toolbar #ov-search')).not.toBeNull()
    expect(document.getElementById('ov-search-btn')).toBeNull()
    expect(field().tabIndex).toBe(0)
  })

  it('filters the log and reports the hit count', () => {
    seed(req({ id: 1, url: 'https://a.test/alpha' }), req({ id: 2, url: 'https://a.test/bravo' }))
    type('bravo')

    const ids = [...document.querySelectorAll('#ov-list .ov-row')]
      .map(el => (el as HTMLElement).dataset.id)
    expect(ids).toEqual(['2'])
    expect(document.getElementById('ov-hits')?.textContent).toBe('1 hit')
  })

  it('clears the term on Escape', () => {
    seed(req({ id: 1, url: 'https://a.test/alpha' }), req({ id: 2, url: 'https://a.test/bravo' }))
    type('bravo')

    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(field().value).toBe('')
    expect(document.querySelectorAll('#ov-list .ov-row')).toHaveLength(2)
  })

  it('does not let the toolbar drag swallow focus from the field', () => {
    // The toolbar is a drag handle; preventDefault on its mousedown would stop
    // the input ever taking focus, which is what made search unusable.
    const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    field().dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
  })
})

describe('refreshClusterBadge', () => {
  /** Register a badge the way the badge pipeline would, then refresh it. */
  function badgeFor(sel: string, ids: number[]): HTMLDivElement {
    const badge = document.createElement('div')
    badge.className = 'ov-float-badge'
    document.documentElement.appendChild(badge)
    ov.selectorBadges.set(sel, badge)
    ov.selectorReqIds.set(sel, ids)
    ov.refreshClusterBadge(sel)
    return badge
  }

  it('does nothing when the selector has no badge', () => {
    expect(() => ov.refreshClusterBadge('#missing')).not.toThrow()
  })

  it('renders a single endpoint inline, with no circle or popup', () => {
    seed(req({ id: 1, url: 'https://a.test/only' }))
    const badge = badgeFor('#one', [1])
    expect(badge.className).toContain('ov-fb-single')
    expect(badge.querySelector('.ov-fb-circle')).toBeNull()
    expect(badge.querySelector('.ov-fb-popup')).toBeNull()
  })

  it('renders a counted cluster with a popup for two or more', () => {
    seed(req({ id: 1 }), req({ id: 2 }))
    const badge = badgeFor('#two', [1, 2])
    expect(badge.className).toContain('ov-fb-cluster')
    expect(badge.querySelector('.ov-fb-circle')?.textContent).toBe('2')
    expect(badge.querySelectorAll('.ov-fb-row')).toHaveLength(2)
  })

  it('updates the count in place when the cluster grows', () => {
    seed(req({ id: 1 }), req({ id: 2 }))
    const badge = badgeFor('#grow', [1, 2])
    const circle = badge.querySelector('.ov-fb-circle')

    ov.handleOverlayMessage({ __apiOverlay: true, ...req({ id: 3 }) })
    ov.selectorReqIds.set('#grow', [1, 2, 3])
    ov.refreshClusterBadge('#grow')

    expect(badge.querySelector('.ov-fb-circle')).toBe(circle)  // not rebuilt
    expect(circle?.textContent).toBe('3')
    expect(badge.querySelectorAll('.ov-fb-row')).toHaveLength(3)
  })

  it('removes stale rows when the cluster shrinks', () => {
    seed(req({ id: 1 }), req({ id: 2 }), req({ id: 3 }))
    const badge = badgeFor('#shrink', [1, 2, 3])
    ov.selectorReqIds.set('#shrink', [1])
    ov.refreshClusterBadge('#shrink')
    expect(badge.querySelectorAll('.ov-fb-row')).toHaveLength(1)
  })

  it('downgrades to the single layout when only one request remains', () => {
    seed(req({ id: 1 }), req({ id: 2 }))
    const badge = badgeFor('#down', [1, 2])
    ov.selectorReqIds.set('#down', [1])
    ov.refreshClusterBadge('#down')
    expect(badge.className).toContain('ov-fb-single')
  })

  it('keeps the popup open across a refresh', () => {
    seed(req({ id: 1 }), req({ id: 2 }))
    const badge = badgeFor('#open', [1, 2])
    badge.classList.add('ov-fb-open')
    ov.refreshClusterBadge('#open')
    expect(badge.querySelector('.ov-fb-popup')?.classList.contains('ov-fb-popup-show')).toBe(true)
  })
})

describe('click-away dismissal', () => {
  /** A full press on `el`: the capture-phase pair the dismissal path listens for. */
  const clickOn = (el: Element) => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }

  const pageButton = () => {
    document.body.innerHTML = '<button id="page-btn">go</button>'
    return document.getElementById('page-btn')!
  }

  it('collapses the panel to the pill when the page is clicked', () => {
    clickOn(pageButton())
    expect(pill()).not.toBeNull()
    expect(panel()?.style.display).toBe('none')
  })

  it('leaves the panel open when the click lands inside it', () => {
    clickOn(document.getElementById('ov-list')!)
    expect(pill()).toBeNull()
    expect(panel()?.style.display).not.toBe('none')
  })

  it('leaves the panel open when the click lands on an endpoint badge', () => {
    // Badge rows navigate into the panel, so a press there is not a click-away.
    const badge = document.createElement('div')
    badge.className = 'ov-float-badge'
    badge.innerHTML = '<div class="ov-fb-row" data-id="1"></div>'
    document.documentElement.appendChild(badge)

    clickOn(badge.querySelector('.ov-fb-row')!)
    expect(pill()).toBeNull()
    expect(panel()?.style.display).not.toBe('none')
  })

  it('ignores a drag that began inside the panel and ended on the page', () => {
    // Selecting response text past the panel edge lands its click on the page.
    const btn = pageButton()
    panel()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(pill()).toBeNull()
  })

  it('does not re-arm from a stale press once the drag click is spent', () => {
    const btn = pageButton()
    panel()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    clickOn(btn)
    expect(pill()).not.toBeNull()
  })

  it('is inert once collapsed', () => {
    ov.setDockState('pill')
    clickOn(pageButton())
    expect(pill()).not.toBeNull()
    expect(panel()?.style.display).toBe('none')
  })
})
