// Repairs a paused site, and rehearses every working site once a day so most breakage is found before a customer
// meets it. Only made-up details are used here, and the button is never pressed.
import { problems, repairProblems } from '../engine/check.js'
import { MADE_UP, inPage, lookUp, repair, runScript } from '../engine/run.js'
import { collect, noteTerms } from './bumps.js'
import { capture, withPage } from './browser-page.js'
import { event } from './events.js'
import { noteObstacle } from './obstacles.js'
import { current, hold, older, pause, propose, recordRun, startTrial, unblocked } from './scripts.js'
import { HOUR, later } from './time.js'

const WAITS = [1, 6, 24]
const NOBODY = { firstName: 'Zzyxqa', lastName: 'Qwvbnop', city: 'Austin', state: 'TX', stateName: 'Texas' }
const rehearse = (ctx, page, body) => runScript(page, body, MADE_UP, { settle: ctx.config.settle, accepted: [body.id] })

export async function probe(ctx, site) {
  const script = await current(ctx.db, site)
  await ctx.db.run('UPDATE sites SET probed_at = ? WHERE id = ?', ctx.now(), site)
  await withPage(ctx, site, async (page) => {
    const bumps = new Map() // kind: what the page said at that moment
    const look = async (...kinds) => { const seen = await inPage(page, 'words').catch(() => undefined); for (const k of kinds) bumps.set(k, seen) }
    await rehearseSite(ctx, page, script, look)
    const { id } = await ctx.db.one('SELECT max(id) AS id FROM captures WHERE site = ? AND person IS NULL', site)
    for (const [kind, seen] of bumps) await collect(ctx, page, site, kind, { seen, capture: id })
  })
}

async function rehearseSite(ctx, page, script, look) {
  const { site, body: { closed, after, search, noSearch } } = script
  const note = (kind, reason) => noteObstacle(ctx, site, kind, ctx.now().slice(0, 10), reason)
  const out = await rehearse(ctx, page, script.body)
  await recordRun(ctx, script, { part: 'form', rehearsal: true, status: out.status, reason: out.reason })
  if (out.captcha && !out.captcha.solved) { await note('captcha', 'The form has a check that is meant for people'); await look('captcha') }
  if (out.terms.length) await look('terms')
  if (out.status === 'blocked') await look('blocked')
  await capture(ctx, page, { site, label: out.status === 'blocked' ? 'Blocked' : 'Daily rehearsal' })
  if (after.startsWith('email_') && !ctx.config.mailDomain) await note('email_step', `The site emails a ${after.slice(6)} that finishes the request, and there is no mail address set up to receive it`)
  if (!search) await note('no_search', noSearch ?? 'Nobody has worked out how to search this site')

  if (closed) {
    // A form that was closed has opened, so its steps can be written now
    if (out.status === 'blocked') await note('blocked', closed)
    else if (ctx.model) return pause(ctx, script, 'form', 'the form can be opened now and has no steps yet')
  } else {
    if (out.status === 'blocked') return hold(ctx, site, out.reason)
    if (out.status === 'broken') return pause(ctx, script, 'form', out.reason)
    await unblocked(ctx, site)
    const decision = await noteTerms(ctx, site, out.terms, { rehearsal: true })
    // The terms are fine with us, but the script has no step that ticks the box
    if (out.terms.length && decision === 'accepted' && out.status === 'needs_customer') return pause(ctx, script, 'form', out.reason)
  }
  if (!search) return clean(ctx, site)
  const found = await lookUp(page, script.body, search.control, { settle: ctx.config.settle, pages: 1 })
  const lost = found.status === 'ready' && !found.records.length
  const status = lost ? 'broken' : found.status
  const reason = lost ? 'the search no longer finds a name it always lists' : found.reason
  await recordRun(ctx, script, { part: 'search', rehearsal: true, status, reason })
  if (status === 'blocked') { await look('blocked'); return hold(ctx, site, reason) }
  if (status === 'broken') return pause(ctx, script, 'search', reason)
  await unblocked(ctx, site)
  await clean(ctx, site)
}
const clean = (ctx, site) => ctx.db.run('UPDATE sites SET heal_tries = 0, heal_at = NULL WHERE id = ?', site)

export async function heal(ctx, site) {
  const row = await ctx.db.one('SELECT * FROM sites WHERE id = ?', site)
  const script = await current(ctx.db, site)
  const parts = ['form', 'search'].filter((p) => row[`${p}_paused`])
  await withPage(ctx, site, async (page) => {
    for (const part of parts) {
      const result = await (part === 'form' ? healForm : healSearch)(ctx, page, script)
      if (result === 'blocked') return
      // Counted even when it worked, so a repair that keeps failing for real waits longer each time and then alerts.
      // A daily rehearsal that goes well sets the count back to zero.
      const tries = row.heal_tries + 1
      const hours = WAITS[Math.min(tries, WAITS.length) - 1]
      await ctx.db.run(`UPDATE sites SET heal_tries = ?, heal_at = ? ${result ? `, ${part}_paused = NULL` : ''} WHERE id = ?`, tries, later(ctx.now(), hours * HOUR), site)
      const level = tries === WAITS.length ? 'alert' : result ? 'info' : 'warn'
      await event(ctx, level, result ? 'repaired' : 'repair_failed', result ? `The ${part} works again: ${result}${tries >= WAITS.length ? `. That is repair number ${tries} without a clean day` : ''}` : `Could not repair the ${part} (try ${tries}). Trying again in ${hours} hours`, { site })
      if (!result && level === 'alert') await noteObstacle(ctx, site, 'broken', part, `The ${part} could not be repaired after ${tries} tries: ${row[`${part}_paused`]}`)
      if (!result) return
    }
  })
}

async function healForm(ctx, page, script) {
  const first = await rehearse(ctx, page, script.body)
  if (first.status === 'blocked' && script.body.closed) return 'the form is closed again'
  if (first.status === 'blocked') { await hold(ctx, script.site, first.reason); return 'blocked' }
  if (first.status === 'ready') return 'it was a passing problem'

  // Sites sometimes put an old page back. A new search setting is kept, only the form steps go back.
  for (const old of await older(ctx.db, script.site)) {
    const body = { ...script.body, steps: old.body.steps }
    if (repairProblems(script.body, body).length || !await holdsUp(ctx, page, script.body, body)) continue
    await startTrial(ctx, body, { origin: `form steps from version ${old.version}` })
    return `went back to the steps of version ${old.version}`
  }

  const propose_ = ctx.model && (async (x) => ctx.model.findField(x).catch((error) => modelFailed(ctx, script.site, error)))
  const fixed = await repair(page, script.body, undefined, { propose: propose_, settle: ctx.config.settle })
  if (fixed && await holdsUp(ctx, page, script.body, fixed.script, fixed.changes)) {
    const origin = fixed.changes.some((c) => c.by !== 'matched by label') ? 'moved field found by the model' : 'moved field matched by label'
    await startTrial(ctx, fixed.script, { origin, changes: fixed.changes })
    return origin
  }

  if (!ctx.model) return null
  await rehearse(ctx, page, script.body)
  const written = await ctx.model.writeScript({ id: script.site, start: script.body.start, html: await inPage(page, 'snapshot', Object.values(MADE_UP)), before: script.body })
    .catch((error) => modelFailed(ctx, script.site, error))
  if (!written) return null
  const body = { ...script.body, ...written, closed: undefined, version: script.body.version + 1 }
  // Same steps in the same order with the same details: only the places changed, so the old script keeps its words
  const shape = (s) => JSON.stringify(s.steps.map((x) => [x.op, x.field ?? null]))
  const moved = { ...script.body, version: body.version, steps: script.body.steps.map((s, i) => ({ ...s, find: written.steps[i]?.find ?? s.find })) }
  if (shape(body) === shape(script.body) && written.asks === script.body.asks && written.after === script.body.after) {
    if (!await holdsUp(ctx, page, script.body, moved, moved.steps.map((s, step) => ({ step })))) return null
    await startTrial(ctx, moved, { origin: 'rewritten by the model, same steps' })
    return 'rewritten by the model'
  }
  // The form asks for something different now. It goes on trial like any repair when a second reading agrees on every
  // field. When it does not, details could land in the wrong place, so a person looks.
  if (problems(body).length) return null
  if (await holdsUp(ctx, page, null, body, body.steps.map((s, step) => ({ step })))) {
    await startTrial(ctx, body, { origin: 'rewritten by the model, new steps' })
    return 'rewritten by the model for a changed form'
  }
  if ((await rehearse(ctx, page, body)).status === 'ready') await propose(ctx, body, { origin: 'rewritten by the model', why: 'a second reading did not agree on every field' })
  return null
}

// Every check a repair has to pass before it meets one real request
async function holdsUp(ctx, page, before, after, changes = []) {
  if (before && repairProblems(before, after).length) return false
  const run = await rehearse(ctx, page, after)
  if (run.status !== 'ready' || !await inPage(page, 'distinct', after)) return false
  if (!ctx.model || !changes.length) return true
  // A second opinion that is not told what the script expects
  const steps = changes.map((c) => after.steps[c.step])
  const read = await ctx.model.readFields(after.id, await inPage(page, 'snapshot', Object.values(MADE_UP)), steps.map((s) => s.find[0]))
    .catch((error) => modelFailed(ctx, after.id, error))
  if (!read) return false
  const same = { stateName: 'state', submit_button: 'submit', agreement: 'terms' }
  const wrong = steps.filter((s) => {
    const holds = read.get(s.find[0]), wants = s.field ?? (s.op === 'submit' || s.op === 'terms' ? s.op : 'other')
    return (same[holds] ?? holds) !== (same[wants] ?? wants)
  })
  if (wrong.length) await event(ctx, 'warn', 'repair_rejected', `A repair was thrown away because the second check read it differently: ${wrong.map((s) => s.means).join(', ')}`, { site: after.id })
  return !wrong.length
}

async function modelFailed(ctx, site, error) {
  await event(ctx, 'warn', 'model_failed', `The model could not help: ${error.message.slice(0, 200)}`, { site })
  return null
}

async function healSearch(ctx, page, script) {
  const { control } = script.body.search
  const look = (who, card) => lookUp(page, script.body, who, { settle: ctx.config.settle, card, pages: 1 })
  const first = await look(control)
  if (first.status === 'blocked') { await hold(ctx, script.site, first.reason); return 'blocked' }
  if (first.records?.length) return 'it was a passing problem'
  if (first.status !== 'ready') return null
  const card = await inPage(page, 'suggestCard', control)
  if (!card) return null
  const again = await look(control, [card])
  const nobody = await look(NOBODY, [card])
  if (!again.records?.length || nobody.status !== 'ready' || nobody.records.length) return null
  const body = { ...script.body, version: script.body.version + 1, search: { ...script.body.search, card: [card] } }
  if (repairProblems(script.body, body).length) return null
  await startTrial(ctx, body, { origin: 'result cards found from a known name', part: 'search', changes: [{ means: 'one search result', was: script.body.search.card, now: card }] })
  return 'found where the results moved to'
}
