// Fills in a broker's form and stops before the button. Submitting is src/submit.js, and only the pipeline calls it.
// To try one by hand: node dev/try.js <site> [--saved]
import { pageEngine } from './page.js'
import { onSite, problems, repairProblems } from './check.js'

export const MADE_UP = {
  firstName: 'Jordan', lastName: 'Testcase', fullName: 'Jordan Testcase', street: '100 Example Street', city: 'Austin', state: 'TX', stateName: 'Texas',
  zip: '78701', age: '40', birthYear: '1986', email: 'jordan@example.com', phone: '5125550100', listingUrl: 'https://example.com/listing/1',
}

// Playwright waits forever for a page that is stuck loading, so this gives up after a while
export async function inPage(page, method, ...args) {
  let timer
  const tooLong = new Promise((_, no) => { timer = setTimeout(no, 15000, new Error('the page stopped responding')) })
  try { return await Promise.race([page.evaluate(`(${pageEngine})().${method}(...${JSON.stringify(args)})`), tooLong]) } finally { clearTimeout(timer) }
}

export async function runScript(page, script, data, { accepted = [], html, settle = 3000 } = {}) {
  const bad = problems(script)
  if (bad.length) return { status: 'broken', reason: bad.join('; '), done: [], terms: [], captcha: null }
  if (html) await page.setContent(html)
  else {
    const response = await page.goto(script.start, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await page.waitForTimeout(settle)
    if (!onSite(script, page.url())) return { status: 'broken', reason: `moved to ${new URL(page.url()).hostname}`, done: [], terms: [], captcha: null }
    if ([403, 429, 503].includes(response?.status())) return { status: 'blocked', reason: `the site answered ${response.status()}`, done: [], terms: [], captcha: null }
  }
  return inPage(page, 'run', script, data, accepted)
}

// Looks one person up on the broker's public search. "records" are the results that carry their name. "complete" is
// false when the site has more results than were read, and then a missing name proves nothing.
export async function lookUp(page, script, who, { settle = 3000, card = script.search.card, pages = 10 } = {}) {
  const { url, space = '%20', name, link = 'a[href]', next, total } = script.search
  let address = url.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(who[k] ?? '').replaceAll('%20', space))
  const records = []
  let seen = 0
  for (let n = 1; ; n++) {
    const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await page.waitForTimeout(settle)
    if ([403, 429, 503].includes(response?.status())) return { status: 'blocked', reason: `the site answered ${response.status()}` }
    if (!onSite(script, page.url())) return { status: 'broken', reason: `moved to ${new URL(page.url()).hostname}` }
    if (response?.status() >= 500) return { status: 'broken', reason: `the site answered ${response.status()}` }
    const got = await inPage(page, 'results', { card, name, link, next, total, page: n }, who)
    if (got.blocked) return { status: 'blocked', reason: got.blocked }
    records.push(...got.records)
    seen += got.cards
    if (!got.next || n >= pages || !onSite(script, got.next)) return { status: 'ready', records, complete: !got.next && seen >= got.total }
    address = got.next
  }
}

// Tries to repair a broken script against a saved page, or the live one when there is no html.
// Returns a new version for the caller to test further, or null.
// "propose" is where a model plugs in: it gets the script, the step number and a page with personal details removed.
export async function repair(page, script, html, { propose, data = MADE_UP, settle } = {}) {
  let next = structuredClone(script)
  const changes = []
  for (let round = 0; round <= script.steps.length; round++) {
    const result = await runScript(page, next, data, { html, settle, accepted: [script.id] })
    if (result.status === 'ready') {
      if (!changes.length) return null
      next.version = script.version + 1
      return repairProblems(script, next).length ? null : { script: next, changes }
    }
    if (result.status !== 'broken' || result.step === undefined || changes.some((c) => c.step === result.step)) return null
    const step = next.steps[result.step]
    let found = await inPage(page, 'suggest', { ...step, others: next.steps.filter((s) => s !== step).map((s) => s.find) })
    let by = 'matched by label'
    if (!found && propose) {
      const selector = await propose({ script: next, step: result.step, page: await inPage(page, 'snapshot', Object.values(data)) })
      if (typeof selector === 'string') { found = { selector }; by = 'proposed by model' }
    }
    if (!found || !(await inPage(page, 'finds', found.selector))) return null
    changes.push({ step: result.step, means: step.means, was: step.find, now: found.selector, by })
    step.find = [found.selector]
  }
  return null
}
