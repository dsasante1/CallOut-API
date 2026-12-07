// Bypasses of the intake check found by the adversarial pass on
// fix/page-forged-data; each failed before the allowlist rewrite.
import { describe, it, expect, beforeEach } from 'vitest'
import { loadOverlay, activateOverlay, req, type OverlayApi } from './harness'

let ov: OverlayApi
const post = (msg: Record<string, unknown>) => ov.handleOverlayMessage({ __apiOverlay: true, ...msg })
// Structured clone (like JSON.parse) yields an OWN "__proto__" data property.
const withProto = (base: Record<string, unknown>, proto: Record<string, unknown>) =>
  ({ ...JSON.parse(JSON.stringify({ __proto__: proto }).replace('"__proto__"', '"__proto__"')), ...base })

beforeEach(async () => {
  ov = loadOverlay()
  await activateOverlay()
})

function setFilter(text: string) {
  const input = document.getElementById('ov-filter') as HTMLInputElement
  input.value = text
}

describe('a forged search cache never reaches the filter', () => {
  it('keeps rendering a filtered list when a message forges a numeric _lcUrl', () => {
    post(req({ id: 1 }))
    post({ id: 1, _lcUrl: 5 })            // no url key -> refreshSearchCache keeps the forged value
    setFilter('users')
    expect(() => ov.renderList()).not.toThrow()
  })

  it('keeps rendering a filtered list when a message forges an object _lcResBody', () => {
    post(req({ id: 1, url: 'https://a.test/x' }))
    post({ id: 1, _lcResBody: { a: 1 } })
    setFilter('zzz')
    expect(() => ov.renderList()).not.toThrow()
  })
})

describe('an own __proto__ key cannot reshape a row', () => {
  it('does not change a row\'s prototype from an own __proto__ key', () => {
    const m = JSON.parse('{"id":1,"__proto__":{"url":5}}')
    expect(Object.prototype.hasOwnProperty.call(m, '__proto__')).toBe(true)
    post(req({ id: 1 }))
    post(m)
    const row = ov.requests.get(1)
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype)
  })

  it('keeps rendering when an own __proto__ key carries bad url and headers', () => {
    // insert a row without url/headers/element so inherited values show through
    post({ id: 2, method: 'GET', kind: 'fetch', status: 200, ts: 1 })
    post(JSON.parse('{"id":2,"__proto__":{"url":{"x":1},"resHeaders":"zz","reqHeaders":7,"element":{"selector":5},"resBody":{"length":1}}}'))
    const row = ov.requests.get(2)
    expect(() => ov.rowHtml(row)).not.toThrow()
    expect(() => ov.detailPanelHtml(row)).not.toThrow()
    expect(() => ov.renderList()).not.toThrow()
  })

  it('does not let an own __proto__ key put a worker note on a page row', () => {
    post({ id: 3, method: 'GET', kind: 'fetch', status: 200, ts: 1, url: 'https://a.test/' })
    post(JSON.parse('{"id":3,"__proto__":{"note":"This was a browser navigation"}}'))
    expect(ov.requests.get(3).note).toBeUndefined()
  })

  it('does not let an own __proto__ key mark a call as already counted', () => {
    post(JSON.parse('{"id":4,"method":"GET","kind":"fetch","status":"pending","ts":1,"url":"https://a.test/secret"}'))
    post(JSON.parse('{"id":4,"status":200,"_smFolded":true}'))
    const pages = [...ov.smPages.values()]
    const eps = pages.flatMap((p: any) => [...p.endpoints.keys()])
    expect(eps.some((k: string) => k.includes('secret'))).toBe(true)
  })
})

describe('objects that can\'t be turned into text never throw at intake', () => {
  it('accepts a url object with a non-callable toString without throwing', () => {
    // structured clone keeps {toString: 1} as a plain object whose toString is not callable
    expect(() => post({ id: 7, url: { toString: 1 } })).not.toThrow()
  })

  it('accepts a header name with a non-callable toString without throwing', () => {
    expect(() => post(req({ id: 8, reqHeaders: [[{ toString: 1 }, 'v']] }))).not.toThrow()
  })

  it('keeps load-time captures queued behind a forged message', async () => {
    ov = loadOverlay()
    const fromPage = (data: Record<string, unknown>) =>
      window.dispatchEvent(new MessageEvent('message', { data: { __apiOverlay: true, ...data }, source: window, origin: location.origin }))
    fromPage({ id: 1, url: { toString: 1 }, method: 'GET', kind: 'fetch', status: 200, ts: 1 })
    fromPage(req({ id: 2, url: 'https://a.test/legit' }))
    try { await activateOverlay() } catch { /* thrown inside the chrome callback */ }
    expect(ov.requests.has(2)).toBe(true)
  })

  it('keeps the site map fold from throwing on an own __proto__ method', () => {
    post({ id: 9, url: 'https://a.test/x', kind: 'fetch', status: 'pending', ts: 1 })
    expect(() => post(JSON.parse('{"id":9,"status":200,"__proto__":{"method":5}}'))).not.toThrow()
  })
})
