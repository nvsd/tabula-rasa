// Whatever a site puts in our way becomes one row to investigate: what the page said, the documents it links to, what
// the model makes of it, and what a person decided. Everything here comes from rehearsals with made-up details.
import { inPage } from '../engine/run.js'
import { event } from './events.js'
import { fingerprint } from './evidence.js'
import { DAY, later } from './time.js'

export const BUMPS = {
  terms: 'Terms to accept', captcha: 'A check meant for people', blocked: 'Blocks our browser', photo_id: 'Asks for ID',
  email_step: 'Finishes by email', no_search: 'Cannot be searched yet', choose_record: 'Could not pick the record',
  refused_state: 'Refuses people from some states', not_accepted: 'Refused a filled-in form', keeps_returning: 'Listing still up after we sent the request',
  broken: 'Could not be repaired',
}
const wordingMark = (terms) => fingerprint(JSON.stringify(terms.map((t) => t.text).sort()))
const find = (db, site, kind) => db.one('SELECT * FROM bumps WHERE site = ? AND kind = ?', site, kind)

// "mark" stands for what the model has to read. Terms have none until their documents are collected.
export async function noteBump(ctx, site, kind, reason) {
  if (!BUMPS[kind]) return
  const now = ctx.now()
  const { times } = await ctx.db.one(`INSERT INTO bumps (site, kind, reason, mark, first_at, last_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (site, kind) DO UPDATE SET times = times + 1, reason = excluded.reason, last_at = excluded.last_at, updated_at = excluded.updated_at RETURNING times`,
  site, kind, reason, kind === 'terms' ? null : kind, now, now, now)
  if (times === 1) await event(ctx, 'info', 'bump', `New bump: ${BUMPS[kind]}. ${reason}`, { site })
}

// Keeps the terms on the form. Returns the decision that applies to exactly this wording: "new", "accepted" or "refused".
export async function noteTerms(ctx, site, terms, { rehearsal = false } = {}) {
  if (!terms.length) return 'accepted'
  const wording = wordingMark(terms), known = await find(ctx.db, site, 'terms')
  if (known?.wording_mark === wording) return known.state
  const stops = terms.some((t) => t.how === 'checkbox')
  await noteBump(ctx, site, 'terms', stops ? 'The form has a box that accepts terms' : 'The page says that using it accepts terms')
  await ctx.db.batch([
    ["UPDATE bumps SET state = 'new', wording = ?, wording_mark = ?, stops = ?, mark = NULL, collected_at = NULL WHERE site = ? AND kind = 'terms'", JSON.stringify(terms.map(({ how, text, links }) => ({ how, text, links }))), wording, stops ? 1 : 0, site],
    ...(rehearsal ? [] : [['UPDATE sites SET probed_at = NULL WHERE id = ?', site]]), // a rehearsal collects the documents
  ])
  if (known) await event(ctx, 'alert', 'terms_changed', 'The terms on the form changed, so they need a new decision', { site })
  return 'new'
}
export const termsDecision = async (ctx, site) => (await find(ctx.db, site, 'terms'))?.state

// Saves the page, its picture and every linked document. Done again after a week, or when somebody asks.
// "seen" is what the page said when it got in the way. This opens other pages, so it has to come last.
export async function collect(ctx, page, site, kind, { seen, capture }) {
  const bump = await find(ctx.db, site, kind)
  if (!bump || bump.collected_at > later(ctx.now(), -7 * DAY)) return
  const save = async (text) => { const file = `bumps/${fingerprint(text)}`; await ctx.files.put(file, text); return file }
  const links = [...new Set(JSON.parse(bump.wording).flatMap((t) => t.links))]
  const documents = []
  for (const url of links) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await page.waitForTimeout(ctx.config.settle)
      const said = await inPage(page, 'words')
      if (said.blocked) throw new Error(said.blocked)
      documents.push({ url, title: said.title || url, file: await save(said.text) })
    } catch (error) { documents.push({ url, title: url, error: error.message.split('\n')[0].slice(0, 150) }) }
  }
  const before = JSON.parse(bump.documents), changed = documents.filter((d) => d.file && before.some((b) => b.url === d.url && b.file && b.file !== d.file))
  await ctx.db.run('UPDATE bumps SET page = ?, documents = ?, capture = coalesce(?, capture), collected_at = ?, updated_at = ?, mark = ? WHERE id = ?',
    seen ? JSON.stringify({ url: seen.url, title: seen.title, file: await save(seen.text) }) : bump.page, JSON.stringify(documents), capture ?? null, ctx.now(), ctx.now(),
    kind === 'terms' ? fingerprint(bump.wording_mark + documents.map((d) => d.file ?? d.error).join()) : `${kind} with its page`, bump.id)
  if (changed.length) await event(ctx, 'alert', 'document_changed', `The site changed: ${changed.map((d) => d.title).join(', ')}`, { site })
}

// The model reads what was collected, then answers any question that is waiting
export async function study(ctx, id) {
  const bump = await ctx.db.one('SELECT b.*, s.name FROM bumps b JOIN sites s ON s.id = b.site WHERE b.id = ?', id)
  if (!bump || !ctx.model) return
  const page = JSON.parse(bump.page ?? 'null')
  const documents = await Promise.all(JSON.parse(bump.documents).map(async (d) => ({ url: d.url, title: d.title, text: d.file ? await ctx.files.get(d.file) : `(could not be opened: ${d.error})` })))
  const facts = { site: bump.site, name: bump.name, problem: BUMPS[bump.kind], reason: bump.reason, wording: JSON.parse(bump.wording).map((t) => t.text), page: page && { ...page, text: await ctx.files.get(page.file) }, documents, us: await aboutUs(ctx, bump.site) }
  const everything = squash([...facts.wording, facts.page?.text, ...documents.map((d) => d.text)].join(' '))
  // Words the model puts in quotes have to be on the page
  const real = (quote) => quote && everything.includes(squash(quote)) ? quote : ''

  if (bump.mark !== bump.advised_mark) {
    const advice = await ctx.model.advise(facts)
    advice.points = advice.points.map((p) => ({ ...p, quote: real(p.quote) }))
    await ctx.db.run('UPDATE bumps SET advice = ?, advised_mark = ?, updated_at = ? WHERE id = ?', JSON.stringify(advice), bump.mark, ctx.now(), id)
    bump.advice = JSON.stringify(advice)
  }
  const notes = await ctx.db.all('SELECT * FROM bump_notes WHERE bump = ? ORDER BY id', id)
  if (notes.at(-1)?.who !== 'you') return
  const { answer, quotes } = await ctx.model.answer({ ...facts, advice: bump.advice, notes })
  const found = quotes.filter(real)
  await addNote(ctx, id, 'ai', [answer, ...found.map((q) => `“${q}”`)].join('\n\n'))
}
// What is true of this service today, so that the advice fits it
async function aboutUs(ctx, site) {
  const script = await ctx.db.one("SELECT body FROM scripts WHERE site = ? AND status = 'live'", site), email = script && JSON.parse(script.body).email
  return [
    await isSending(ctx.db) ? 'Removal requests are being sent.' : 'No removal request has been sent to any site yet. The service only visits the sites with made-up details, to find out what gets in the way.',
    'Visits with made-up details fill in the form but never tick a box that accepts terms, and never press the button.',
    email ? `Instead of using the form, we can send this site a removal request by email, to ${email}.` : 'We have no email address for removal requests to this site.',
    ctx.config.mailDomain ? `We can receive the site's emails, links and codes at ${ctx.config.mailDomain}, with one address for each request.` : 'Sending and receiving email is built, with one address for each request. It waits for the owner to choose a domain.',
  ].join('\n')
}
const squash = (text) => String(text ?? '').toLowerCase().replace(/[“”"‘’'\s]+/g, ' ')
const addNote = (ctx, bump, who, text) => ctx.db.run('INSERT INTO bump_notes (bump, who, text, at) VALUES (?, ?, ?, ?)', bump, who, text, ctx.now())

export async function askAbout(ctx, id, question) {
  const text = String(question ?? '').trim()
  if (!text) throw new Error('write a question first')
  if (!ctx.model) throw new Error('the AI help is switched off (REPAIR_AGENT)')
  if (!await ctx.db.one('SELECT 1 FROM bumps WHERE id = ?', id)) throw new Error('that bump is not here')
  const last = await ctx.db.one('SELECT who, text FROM bump_notes WHERE bump = ? ORDER BY id DESC LIMIT 1', id)
  if (last?.who === 'you' && last.text === text) return // sent twice
  await addNote(ctx, id, 'you', text)
}

export const readAgain = (ctx, id) => ctx.db.run('UPDATE bumps SET advised_mark = NULL, updated_at = ? WHERE id = ?', ctx.now(), id)

// A person's decision. Terms are accepted or refused for one site, and only for the wording they looked at.
export async function decideBump(ctx, id, state, seenAt) {
  const bump = await ctx.db.one('SELECT * FROM bumps WHERE id = ?', id)
  if (!bump) throw new Error('that bump is not here')
  if (!(bump.kind === 'terms' ? ['new', 'accepted', 'refused'] : ['new', 'done']).includes(state)) throw new Error('that is not one of the choices')
  if (bump.state === state) return
  if (state === 'accepted' && bump.wording_mark !== seenAt) throw new Error('the terms changed while you were reading. Look again first')
  await ctx.db.run('UPDATE bumps SET state = ?, updated_at = ? WHERE id = ?', state, ctx.now(), id)
  const text = { new: 'Opened again', accepted: 'Terms accepted', refused: 'Terms refused', done: 'Marked as dealt with' }[state]
  await event(ctx, 'info', 'bump_decided', `${BUMPS[bump.kind]}: ${text}`, { site: bump.site, wording: bump.wording_mark })
  if (state !== 'accepted') return
  await ctx.db.run('UPDATE sites SET probed_at = NULL WHERE id = ?', bump.site)
  // Requests that stopped at these terms can go on. Loaded here because tasks.js needs this file too.
  const { answerTask } = await import('./tasks.js')
  for (const t of await ctx.db.all("SELECT id FROM tasks WHERE site = ? AND kind = 'terms' AND done_at IS NULL", bump.site)) await answerTask(ctx, t.id, 'retry')
}

// While collecting, every site is searched and rehearsed, and nothing is sent. It is how a new installation starts.
export const isSending = async (db) => Boolean(await db.one("SELECT 1 FROM marks WHERE name = 'sending'"))
export async function setSending(ctx, on) {
  if (await isSending(ctx.db) === on) return
  await ctx.db.run(on ? "INSERT INTO marks (name, value) VALUES ('sending', ?)" : "DELETE FROM marks WHERE name = 'sending' AND ? <> ''", ctx.now())
  await event(ctx, 'info', on ? 'sending' : 'collecting', on ? 'A person started sending requests' : 'A person paused sending. Only collecting now')
}
export async function collectNow(ctx) {
  await ctx.db.batch([['UPDATE sites SET probed_at = NULL'], ['UPDATE bumps SET collected_at = NULL']])
  await event(ctx, 'info', 'collect_asked', 'A person asked to collect from every site now')
}
