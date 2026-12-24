// One request to one site, from looking for the listing to proving it is gone. Each stage reads the request's
// row, does one thing and writes the row back. queue.js then plans whatever the row says comes next.
import { inPage, lookUp, runScript } from '../engine/run.js'
import { nextCheck, takedownStatus } from '../engine/takedown.js'
import { capture, withPage } from './browser-page.js'
import { passCheck } from './captcha.js'
import { addEvidence, checksFor } from './evidence.js'
import { event } from './events.js'
import * as law from './legal.js'
import { canEmail, letter } from './letter.js'
import { noteObstacle } from './obstacles.js'
import { current, hold, lostTrial, pause, recordRun, sameTerms, stopSite, unblocked, won } from './scripts.js'
import { press } from './submit.js'
import { needPerson } from './tasks.js'
import { DAY, later } from './time.js'
import { open, scrub, seal } from './vault.js'

const MAX_TRIES = 3, MAX_CYCLES = 3, MAX_BLOCKS = 4, SEARCH_AGAIN = 90 * DAY
export const keyOf = (r) => `${r.id}:${r.cycle}`

export async function load(ctx, id, ...statuses) {
  const r = await ctx.db.one('SELECT * FROM requests WHERE id = ?', id)
  if (!r?.person || !statuses.includes(r.status)) return null // moved on since the job was planned
  const person = await ctx.db.one('SELECT * FROM people WHERE id = ?', r.person)
  const who = open(ctx.config.masterKey, person, person.sealed_details)
  return { r, person, who, script: await current(ctx.db, r.site) }
}

export async function update(ctx, r, values) {
  const keys = Object.keys(values)
  await ctx.db.run(`UPDATE requests SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...Object.values(values), ctx.now(), r.id)
  Object.assign(r, values)
}

// Runs the control search first. If the site cannot find a name it always lists, "not found" means nothing.
async function search(ctx, page, script, who, options = {}) {
  const start = Date.now()
  const settle = ctx.config.settle
  let out = await lookUp(page, script.body, script.body.search.control, { settle, pages: 1 })
  if (out.status === 'ready' && !out.records.length) out = { status: 'broken', reason: 'the search no longer finds a name it always lists' }
  if (out.status === 'ready') out = await lookUp(page, script.body, who, { settle })
  await recordRun(ctx, script, { part: 'search', status: out.status, reason: out.reason, ms: Date.now() - start, ...options })
  if (out.status === 'blocked') await hold(ctx, script.site, out.reason)
  if (out.status === 'broken') await pause(ctx, script, 'search', out.reason)
  if (out.status === 'ready') { await unblocked(ctx, script.site); await won(ctx, script, 'search') }
  return out
}

export async function find(ctx, id) {
  const it = await load(ctx, id, 'finding')
  if (!it) return
  const { r, person, who, script } = it
  if (!script.body.search) return needPerson(ctx, r, 'find_listing', 'This site has no automatic search yet, so someone has to look for the listing')
  const out = await withPage(ctx, (page) => search(ctx, page, script, who))
  if (out.status !== 'ready') return
  const all = [...out.records].sort((a, b) => b.sameStreet - a.sameStreet)
  const strong = [...new Map(all.filter((x) => x.strong).map((x) => [x.url ?? x.text, x])).values()]
  const possible = strong.length ? strong : all.filter((x) => x.sameState && x.ageFits !== false)
  const home = strong.filter((x) => x.sameStreet)
  if (home.length === 1) return listed(ctx, it, { ...home[0], others: strong.filter((x) => x !== home[0]).map(idOf) }, 'Found the listing, at the same street address')
  if (strong.length === 1 && out.complete) return listed(ctx, it, { ...strong[0], others: [] }, 'Found the listing')
  if (possible.length) {
    await update(ctx, r, { sealed_candidates: seal(ctx.config.masterKey, person, possible.slice(0, 50)) })
    return needPerson(ctx, r, 'choose_match', `${possible.length} listings could be this person`)
  }
  if (!out.complete) return needPerson(ctx, r, 'find_listing', 'The site has more people with this name than it lets us read')
  await update(ctx, r, { status: 'not_listed', next_at: later(ctx.now(), SEARCH_AGAIN) })
  await event(ctx, 'info', 'not_listed', 'Not listed, so nothing was sent. Looking again in 90 days', { site: r.site, request: r.id })
}

export const idOf = (x) => x.url ?? x.text

// "others" are the people with the same name and town who are known not to be this one, or null when nobody has looked
export async function listed(ctx, { r, person }, listing, text) {
  await update(ctx, r, { status: 'ready', sealed_candidates: null, sealed_listing: seal(ctx.config.masterKey, person, { url: listing.url ?? null, text: listing.text ?? null, others: listing.others ?? null }) })
  await event(ctx, 'info', 'found', text, { site: r.site, request: r.id })
}

export async function submit(ctx, id) {
  const it = await load(ctx, id, 'ready')
  if (!it) return
  const { r, person, who, script } = it
  const permit = law.request(r, person, script.body.asks)
  if (!law.weMaySend(permit)) return needPerson(ctx, r, 'customer_must_send', `In ${person.state} the customer has to send this request themselves`)
  const listing = open(ctx.config.masterKey, person, r.sealed_listing)
  const data = { ...who, listingUrl: listing?.url ?? undefined, ...(ctx.config.mailDomain && { email: `${r.id}@${ctx.config.mailDomain}` }) }
  if (!listing?.url && script.body.steps.some((s) => s.field === 'listingUrl' && !s.optional)) return needPerson(ctx, r, 'find_listing', 'The form asks for the address of the listing')

  return withPage(ctx, async (page) => {
    const start = Date.now()
    const out = await runScript(page, script.body, data, { settle: ctx.config.settle })
    await recordRun(ctx, script, { part: 'form', status: out.status, reason: out.reason, ms: Date.now() - start })
    if (out.status === 'broken') return pause(ctx, script, 'form', out.reason)
    if (out.status === 'blocked') {
      const blocks = await hold(ctx, r.site, out.reason)
      return blocks >= MAX_BLOCKS ? noForm(ctx, it, 'blocked', 'The site keeps blocking our browser') : undefined
    }
    await unblocked(ctx, r.site)
    if (!await sameTerms(ctx, script, out.terms)) return
    if (out.status === 'needs_customer') return noForm(ctx, it, /agreement|terms/.test(out.reason) ? 'terms' : 'not_accepted', out.reason)
    const button = out.done.at(-1).selector
    if (out.captcha && !out.captcha.solved) {
      await noteObstacle(ctx, r.site, 'captcha', keyOf(r), 'The form has a check that is meant for people')
      const check = await passCheck(ctx, page, { r, person, script, button, who: data })
      if (check === 'waiting' || check === 'failed') return noForm(ctx, it, 'captcha', check === 'failed' ? 'The check was not finished' : 'The form has a check that is meant for people. Say when you are ready, and the filled-in form opens')
      // The form went away while someone else had the page, so it may have been sent
      if (check === 'left') return await claimSend(ctx, r, 'form') ? pressed(ctx, it, { result: 'unclear', reason: 'the form was gone after the human check' }) : undefined
    }
    const refused = await inPage(page, 'refused', button)
    if (refused) return tryAgain(ctx, r, `the form does not accept: ${refused}`)

    // Written down before the click. If anything dies from here on, the request is treated as maybe sent and is
    // never clicked again. The recheck decides what really happened.
    if (!await claimSend(ctx, r, 'form')) return
    let answer
    try { answer = await press(page, button, ctx.config.settle) } catch (error) { answer = { result: 'unclear', reason: scrub(error, Object.values(who)) } }
    await recordRun(ctx, script, { part: 'submit', status: answer.result, reason: answer.reason })
    const image = await capture(ctx, page, { person, request: r.id, site: r.site, label: 'After sending', secrets: Object.values(data) })
    if (answer.result === 'accepted') await won(ctx, script, 'form')
    if (answer.result === 'rejected') await lostTrial(ctx, script, answer.reason)
    if (await stoppedWorking(ctx, script)) await stopSite(ctx, r.site, 'it stopped accepting requests that used to work')
    if (answer.result === 'rejected') return tryAgain(ctx, r, answer.reason)
    return pressed(ctx, { r, person, script }, answer, image)
  })
}

const claimSend = async (ctx, r, route) => {
  const mine = await ctx.db.one("UPDATE requests SET status = 'submitting', route = ?, submitting_at = ?, updated_at = ? WHERE id = ? AND status = 'ready' AND cycle = ? RETURNING id", route, ctx.now(), ctx.now(), r.id, r.cycle)
  if (mine) r.route = route
  return Boolean(mine)
}

// The form is no use for this request. Writes to the site instead where that is possible, or stops with the reason.
async function noForm(ctx, it, kind, reason) {
  const { r, person, who, script } = it
  if (!canEmail(ctx, script)) return needPerson(ctx, r, kind, reason)
  await noteObstacle(ctx, r.site, kind, keyOf(r), reason)
  const message = letter({ r, person, who, script, listing: open(ctx.config.masterKey, person, r.sealed_listing), now: ctx.now(), mailDomain: ctx.config.mailDomain })
  if (!await claimSend(ctx, r, 'email')) return
  try { await ctx.sendEmail(message) } catch (error) {
    // A named error means it was turned down before it left. Anything else may have gone out, so it is never repeated.
    if (!/^E_/.test(error.code ?? '')) return pressed(ctx, it, { result: 'unclear' })
    await event(ctx, 'warn', 'email_failed', `The email to the site could not be sent: ${error.code}`, { site: r.site, request: r.id })
    return needPerson(ctx, r, kind, reason)
  }
  return pressed(ctx, it, { result: 'accepted' })
}

// Works out what the click achieved. For some sites it only starts the request.
export async function pressed(ctx, { r, person, script }, answer, image) {
  const about = { site: r.site, request: r.id }
  if (answer.result === 'refused_state') {
    await addEvidence(ctx.db, { request: keyOf(r), site: r.site, at: ctx.now(), kind: 'refused_state', file: image })
    return needPerson(ctx, r, 'refused_state', `The site only takes requests from some states, and ${person.state} is not one of them`)
  }
  if (r.route === 'email') return sent(ctx, { r, person, script }, 'emailed')
  if (script.body.after === 'sent') return sent(ctx, { r, person, script }, answer.result === 'accepted' ? 'submitted' : 'maybe_submitted', image, answer.reason)
  await addEvidence(ctx.db, { request: keyOf(r), site: r.site, at: ctx.now(), kind: 'started', file: image })
  if (script.body.after === 'email_link' && ctx.config.mailDomain) {
    await update(ctx, r, { status: 'waiting_email', next_at: later(ctx.now(), 3 * DAY) })
    return event(ctx, 'info', 'waiting_email', 'Started. Waiting for the email with the link that finishes it', about)
  }
  const next = { email_link: ['email_step', 'The site emails a link that finishes the request, and there is no mail address set up to receive it'], email_code: ['email_step', 'The site emails a code to type in, which the pipeline cannot do yet'], choose_record: ['choose_record', 'The site shows a list to pick from, which the pipeline cannot do yet'] }
  return needPerson(ctx, r, ...next[script.body.after])
}

export async function sent(ctx, { r, person, script }, kind, image, reason) {
  const at = ctx.now()
  await addEvidence(ctx.db, { request: keyOf(r), site: r.site, at, kind, file: image })
  const permit = law.send(law.request(r, person, script.body.asks), at, 'us')
  await update(ctx, r, { status: 'watching', proof: 'submitted', submitted_at: at, next_at: nextCheck({ submittedAt: at }), law: permit && JSON.stringify(permit), law_due: law.lateFrom(permit) })
  const text = { submitted: 'Sent, and the site confirmed it', emailed: 'Emailed the request to the site', maybe_submitted: `Sent, but the site did not clearly confirm it${reason ? ` (${reason})` : ''}. The recheck will show`, sent_by_person: 'Finished by a person' }[kind]
  await event(ctx, 'info', kind, `${text}. First recheck in 3 days`, { site: r.site, request: r.id, ...(permit?.due && { answerDue: permit.due }) })
}

async function tryAgain(ctx, r, reason) {
  const tries = r.tries + 1
  await update(ctx, r, { status: 'ready', submitting_at: null, tries })
  await event(ctx, 'warn', 'not_accepted', `The site did not accept the form: ${reason}`, { site: r.site, request: r.id, tries })
  if (tries >= MAX_TRIES) await needPerson(ctx, r, 'not_accepted', `The site refused the form ${tries} times: ${reason}`)
}

// The form still fills in fine, but the site has stopped saying yes. A repair cannot see that, so it stops here.
async function stoppedWorking(ctx, script) {
  const runs = await ctx.db.all("SELECT status FROM runs WHERE site = ? AND part = 'submit' AND status <> 'refused_state' ORDER BY id DESC LIMIT 15", script.site)
  const good = (list) => list.filter((x) => x.status === 'accepted').length
  return runs.length >= 10 && good(runs.slice(0, 5)) === 0 && good(runs.slice(5)) / (runs.length - 5) >= 0.6
}

export async function openLink(ctx, id) {
  const it = await load(ctx, id, 'waiting_email')
  if (!it?.r.sealed_confirm) return
  const { r, person, who } = it
  return withPage(ctx, async (page) => {
    await page.goto(open(ctx.config.masterKey, person, r.sealed_confirm), { waitUntil: 'domcontentloaded', timeout: 45000 })
    await page.waitForTimeout(ctx.config.settle)
    const { thanks } = await inPage(page, 'said')
    const image = await capture(ctx, page, { person, request: r.id, site: r.site, label: 'Confirmation link', secrets: Object.values(who) })
    if (!thanks) return needPerson(ctx, r, 'email_step', 'The emailed link opened, but the site did not say the request is finished')
    await update(ctx, r, { sealed_confirm: null })
    return sent(ctx, it, 'submitted', image)
  })
}

export async function check(ctx, id) {
  const it = await load(ctx, id, 'watching')
  if (!it) return
  const { r, person, who, script } = it
  const about = { site: r.site, request: r.id }
  if (!script.body.search) {
    await update(ctx, r, { proof: 'cannot_verify', next_at: later(ctx.now(), SEARCH_AGAIN) })
    return event(ctx, 'warn', 'cannot_verify', 'This site has no automatic search yet, so we cannot prove whether the listing is gone', about)
  }
  const known = open(ctx.config.masterKey, person, r.sealed_listing)
  const { out, image } = await withPage(ctx, async (page) => {
    const out = await search(ctx, page, script, who)
    return { out, image: out.status === 'ready' && await capture(ctx, page, { person, request: r.id, site: r.site, label: 'Recheck', secrets: Object.values(who) }) }
  })
  if (out.status === 'blocked') return // the site is on hold, and this check runs when that ends
  const at = ctx.now()
  if (out.status === 'broken') {
    await addEvidence(ctx.db, { request: keyOf(r), site: r.site, at, kind: 'check', listing: 'error', control: 'not_found' })
    return update(ctx, r, { next_at: later(at, DAY) })
  }
  // A namesake is not a sign that the listing is still up. A new listing that fits is, unless it is a known namesake.
  const hit = out.records.find((x) => known && idOf(x) === idOf(known)) ?? (known?.others && out.records.find((x) => x.strong && !known.others.includes(idOf(x))))
  if (!hit && !out.complete) {
    await update(ctx, r, { proof: 'cannot_verify', next_at: later(at, SEARCH_AGAIN) })
    return event(ctx, 'warn', 'cannot_verify', 'The site has more people with this name than it lets us read, so we cannot prove whether the listing is gone', about)
  }
  await addEvidence(ctx.db, { request: keyOf(r), site: r.site, at, kind: 'check', listing: hit ? 'found' : 'not_found', control: 'found', file: image })
  const checks = await checksFor(ctx.db, keyOf(r))
  const proof = takedownStatus({ submittedAt: r.submitted_at, checks, now: at })
  await event(ctx, 'info', 'checked', hit ? 'Rechecked: the listing is still there' : 'Rechecked: the listing is not there', { ...about, proof })
  await update(ctx, r, { proof, next_at: nextCheck({ submittedAt: r.submitted_at, checks }) })
  if (proof === 'verified_gone') return update(ctx, r, { law: law.removed(r.law, at), law_due: null })
  if (!['came_back', 'still_public'].includes(proof)) return
  await event(ctx, 'warn', proof, proof === 'came_back' ? 'The listing came back' : 'Still public after 45 days', about)
  if (r.cycle >= MAX_CYCLES) return needPerson(ctx, r, 'keeps_returning', `Sent ${r.cycle} times and the listing is still public. A complaint may be the next step`)
  await update(ctx, r, { cycle: r.cycle + 1, tries: 0, submitted_at: null, submitting_at: null, next_at: null, law: null, law_due: null })
  await listed(ctx, it, { ...hit, others: known?.others }, `Sending it again (round ${r.cycle})`)
}

// A worker died between the click and writing down the answer
export async function recover(ctx) {
  const stuck = await ctx.db.all("SELECT id FROM requests r WHERE status = 'submitting' AND NOT EXISTS (SELECT 1 FROM jobs WHERE subject = r.id AND kind = 'submit' AND state = 'running')")
  for (const { id } of stuck) {
    const it = await load(ctx, id, 'submitting')
    if (it) await pressed(ctx, it, { result: 'unclear', reason: 'the browser stopped right after the click' })
  }
}

export async function deadlines(ctx) {
  const late = await ctx.db.all("SELECT * FROM requests WHERE law_due <= ? AND status = 'watching'", ctx.now())
  for (const r of late) {
    const gone = ['gone_so_far', 'verified_gone'].includes(r.proof)
    await update(ctx, r, { law_due: null, ...(!gone && { law: law.checkDue(r.law, ctx.now()) }) })
    if (!gone) await event(ctx, 'alert', 'overdue', `The site is past its legal deadline (${JSON.parse(r.law).due}) and the listing is not gone`, { site: r.site, request: r.id })
  }
}
