import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { problems, repairProblems } from '../engine/check.js'
import { MADE_UP, inPage, repair, runScript } from '../engine/run.js'
import { SITES as sites } from '../engine/sites.js'
import { openBrowser } from '../dev/browser.js'

const saved = (id) => readFileSync(new URL(`../engine/fixtures/${id}.html`, import.meta.url), 'utf8')
const site = (id) => sites.find((s) => s.id === id)
let browser, page
before(async () => { browser = await openBrowser(); page = await browser.newPage() })
after(() => browser?.close())

test('all scripts follow the rules, and the rules catch bad ones', () => {
  assert.equal(sites.length, 16)
  assert.deepEqual(sites.flatMap(problems), [])
  const bad = (change) => { const s = structuredClone(site('checkpeople')); change(s); return problems(s).length > 0 }
  assert.ok(bad((s) => { s.steps[0].op = 'eval' }))
  assert.ok(bad((s) => { s.steps[0].field = 'ssn' }))
  assert.ok(bad((s) => { s.start = 'https://example.com/' }))
  assert.ok(bad((s) => { s.steps.unshift(s.steps.at(-1)) }))
  assert.ok(bad((s) => { s.closed = 'steps and closed together' }))
  assert.ok(bad((s) => { s.steps = [] }))
})

test('every script reaches the button on its saved form and never submits', async () => {
  const status = {}
  for (const s of sites.filter((x) => !x.closed)) {
    const requests = []
    const listen = (r) => requests.push(r.url())
    page.on('request', listen)
    // The listener has to be in the page before the form is filled
    const html = saved(s.id).replace('<head>', '<head><script>window.sent=0;addEventListener("submit",()=>window.sent++,true)</script>')
    const r = await runScript(page, s, MADE_UP, { html })
    page.off('request', listen)
    status[s.id] = r.status
    assert.equal(r.done.at(-1)?.op, 'submit', `${s.id}: ${r.reason}`)
    assert.equal(await page.evaluate(() => window.sent), 0)
    assert.deepEqual(requests, [])
  }
  assert.deepEqual(Object.keys(status).filter((k) => status[k] === 'needs_customer'), ['checkpeople', 'floridaparcels'])
  assert.equal(Object.values(status).filter((v) => v === 'ready').length, 10)
})

test('hidden trap fields stay empty', async () => {
  for (const id of ['idcrawl', 'mylife']) {
    await runScript(page, site(id), MADE_UP, { html: saved(id) })
    const filled = await page.evaluate(() => [...document.querySelectorAll('input,textarea')].filter((e) => e.value && e.type !== 'hidden' && !['checkbox', 'submit'].includes(e.type) && !e.getBoundingClientRect().width).map((e) => e.name))
    assert.deepEqual(filled, [], id)
  }
})

test('terms are flagged, never ticked, and arbitration behind a link is reported', async () => {
  const r = await runScript(page, site('checkpeople'), MADE_UP, { html: saved('checkpeople') })
  assert.equal(r.status, 'needs_customer')
  assert.ok(r.terms.some((t) => t.arbitration))
  assert.equal(await page.isChecked('#acknowledge'), false)
  const rehearsed = await runScript(page, site('checkpeople'), MADE_UP, { html: saved('checkpeople'), accepted: ['checkpeople'], rehearsal: true })
  assert.equal(rehearsed.status, 'ready') // the box was found, and left alone
  assert.equal(await page.isChecked('#acknowledge'), false)
  const extra = saved('gladiknow').replace('</form>', '<label><input type="checkbox"> I agree to the Terms and to binding arbitration</label></form>')
  const surprise = await runScript(page, site('gladiknow'), MADE_UP, { html: extra })
  assert.equal(surprise.status, 'needs_customer')
  assert.ok(surprise.terms[0].arbitration)
})

test('a bot check page counts as blocked, not broken', async () => {
  const r = await runScript(page, sites[0], MADE_UP, { html: '<title>Just a moment...</title><body>Checking</body>' })
  assert.equal(r.status, 'blocked')
})

test('the page copy a model would see has no personal details', async () => {
  for (const s of sites.filter((x) => !x.closed)) {
    await runScript(page, s, MADE_UP, { html: saved(s.id) })
    await page.evaluate(() => document.forms[0].insertAdjacentHTML('beforeend', '<p>Hello Jordan Testcase, jordan@example.com</p>'))
    const text = await inPage(page, 'snapshot', Object.values(MADE_UP))
    for (const k of ['fullName', 'firstName', 'lastName', 'email', 'phone', 'street', 'listingUrl']) assert.ok(!text.toLowerCase().includes(MADE_UP[k].toLowerCase()), `${s.id}: ${k}`)
  }
})

// Breaks one field at a time the way sites really do, then sees whether the repair finds the same field again.
async function breakStep(s, i, how) {
  await page.setContent(saved(s.id))
  return page.evaluate(({ steps, i, how }) => {
    const pick = (f) => f.map((q) => [...document.querySelectorAll(q)]).find((h) => h.length === 1)?.[0]
    steps.forEach((x, n) => pick(x.find)?.setAttribute('data-truth', n))
    const el = document.querySelector(`[data-truth="${i}"]`)
    if (how === 'removed') { el.labels?.forEach((l) => l.remove()); el.remove() }
    else {
      const labels = [...(el.labels ?? [])]
      el.id = 'f8a21c'; if (el.name) el.name = 'f8a21c'; el.className = 'f8a21c'
      labels.forEach((l) => { if (l.htmlFor) l.htmlFor = 'f8a21c' })
      if (how === 'renamed, no label') { labels.forEach((l) => { if (!l.contains(el)) l.remove() }); el.removeAttribute('placeholder'); el.removeAttribute('aria-label') }
    }
    return '<!DOCTYPE html>' + document.documentElement.outerHTML
  }, { steps: s.steps, i, how })
}

test('repair finds moved fields, gives up when unsure and never picks the wrong one', async (t) => {
  const tally = {}
  for (const how of ['renamed', 'renamed, no label', 'removed']) {
    const count = (tally[how] = { broke: 0, repaired: 0, gaveUp: 0, wrong: [] })
    for (const s of sites) for (const i of s.steps.keys()) {
      const html = await breakStep(s, i, how)
      const r = await runScript(page, s, MADE_UP, { html, accepted: [s.id] })
      if (r.status !== 'broken') continue
      count.broke++
      const fixed = await repair(page, s, html)
      if (!fixed) { count.gaveUp++; continue }
      assert.deepEqual(repairProblems(s, fixed.script), [])
      await page.setContent(html)
      const right = await page.evaluate(({ q, i }) => document.querySelector(q)?.dataset.truth === String(i), { q: fixed.script.steps[i].find[0], i })
      right ? count.repaired++ : count.wrong.push(`${s.id} ${s.steps[i].means} -> ${fixed.script.steps[i].find[0]}`)
    }
  }
  t.diagnostic(JSON.stringify(tally))
  for (const c of Object.values(tally)) assert.deepEqual(c.wrong, [])
})

test('a repair may not change anything but selectors', async () => {
  const s = site('gladiknow')
  const sneaky = structuredClone(s)
  sneaky.steps[0].field = 'phone'
  assert.ok(repairProblems(s, sneaky).length)
  const html = await breakStep(s, 0, 'renamed, no label')
  let asked
  const fixed = await repair(page, s, html, { propose: (x) => { asked = x; return '.f8a21c' } })
  assert.equal(fixed.changes[0].by, 'proposed by model')
  assert.ok(!asked.page.includes('Jordan'))
})
