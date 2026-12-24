// The few pages that show or take personal details. They are plain pages from the server, so nothing private
// is kept in the dashboard's storage in the browser.
import { PERMISSION, STATE_NAMES, addPerson, forget } from './people.js'
import { TASKS, answerTask } from './tasks.js'
import { open } from './vault.js'
import { STATUS } from './view.js'

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const LABELS = { ready: 'I’m ready, open the form', sent: 'It was finished another way', retry: 'Try again', stop: 'Leave this site alone', none: 'None of these, not listed', wait: 'No answer needed, keep going', listing: 'Use this listing', pick: 'Use the chosen listing' }

const page = (title, body, status = 200) => new Response(`<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<style>
:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem}h1{font-size:1.5rem}
label{display:block;margin:.8rem 0}input,select{display:block;font:inherit;padding:.5rem;width:100%;box-sizing:border-box;margin-top:.2rem}
input[type=radio],input[type=checkbox]{display:inline;width:auto;margin-right:.5rem}button{font:inherit;padding:.5rem 1rem;margin:.5rem .5rem 0 0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:1rem;border:1px solid #8886;border-radius:.5rem}.bad{color:#c0362c}
</style><h1>${esc(title)}</h1>${body}</html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'", 'referrer-policy': 'no-referrer' } })

export const loginPage = (wrong) => page('Sign in', `${wrong ? '<p class="bad">That password is not right.</p>' : ''}
<form method="post" action="/login"><label>Password<input type="password" name="password" autocomplete="current-password" required autofocus></label><button>Sign in</button></form>`, wrong ? 401 : 200)
export const errorPage = (message, status = 400) => page('That did not work', `<p>${esc(message)}</p><p><a href="/">Back to the dashboard</a></p>`, status)
const back = () => new Response(null, { status: 303, headers: { location: '/' } })

const field = (name, label, more = '') => `<label>${label}<input name="${name}" ${more}></label>`
export const personPage = () => page('Add a person', `<form method="post" action="/people">
${field('firstName', 'First name', 'required')}${field('middleInitial', 'Middle initial (optional)', 'maxlength="1"')}${field('lastName', 'Last name', 'required')}
${field('email', 'Email', 'type="email" required')}${field('phone', 'Phone (optional)')}${field('street', 'Street address (optional)')}${field('city', 'City', 'required')}
<label>State<select name="state" required><option value="">Choose</option>${Object.entries(STATE_NAMES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
${field('zip', 'ZIP (optional)')}${field('birthYear', 'Birth year (optional, helps pick the right listing)', 'inputmode="numeric" pattern="[0-9]{4}"')}
<label><input type="checkbox" name="permission" value="yes" required>This person agrees: “${esc(PERMISSION)}”</label><button>Add and start looking</button></form>`)

export async function savePerson(ctx, form) {
  const input = Object.fromEntries(form)
  if (/^\d{4}$/.test(input.birthYear ?? '')) input.age = String(new Date(ctx.now()).getUTCFullYear() - Number(input.birthYear))
  await addPerson(ctx, input, input.permission === 'yes' ? PERMISSION : null)
  return back()
}

export async function taskPage(ctx, id) {
  const t = await ctx.db.one('SELECT t.*, s.name, r.person, r.sealed_candidates, r.sealed_listing FROM tasks t JOIN sites s ON s.id = t.site JOIN requests r ON r.id = t.request WHERE t.id = ? AND t.done_at IS NULL', id)
  if (!t?.person) return errorPage('That step is already done.', 404)
  const person = await ctx.db.one('SELECT * FROM people WHERE id = ?', t.person)
  const show = (sealed) => open(ctx.config.masterKey, person, sealed)
  const who = show(person.sealed_details)
  const script = JSON.parse((await ctx.db.one("SELECT body FROM scripts WHERE site = ? AND status = 'live'", t.site)).body)
  const mail = ['read_email', 'email_step'].includes(t.kind) && await ctx.db.one('SELECT sealed_text FROM mails WHERE request = ? ORDER BY id DESC LIMIT 1', t.request)
  const { answers } = TASKS[t.kind]
  const candidates = answers.includes('pick') ? show(t.sealed_candidates) ?? [] : []
  const listing = show(t.sealed_listing)
  const details = [who.fullName, who.age && `about ${who.age}`, [who.street, who.city, who.state, who.zip].filter(Boolean).join(', '), who.email, who.phone].filter(Boolean)
  return page(`${TASKS[t.kind].title}: ${t.name}`, `<p>${esc(t.reason)}.</p>
<pre>${details.map(esc).join('\n')}</pre><p><a href="${esc(script.start)}" rel="noreferrer">Open the site’s form</a></p>${listing?.url ? `<p>Listing: ${esc(listing.url)}</p>` : ''}
${mail ? `<h2>Their latest email</h2><pre>${esc(show(mail.sealed_text))}</pre>` : ''}
<form method="post">${candidates.map((c, i) => `<label><input type="radio" name="value" value="${i}">${esc(c.text)}</label>`).join('')}
${answers.includes('listing') ? field('value', 'Address of the listing', 'type="url" placeholder="https://"') : ''}
${answers.map((a) => `<button name="answer" value="${a}">${LABELS[a]}</button>`).join('')}</form>
<form method="post" action="/people/${esc(t.person)}/forget"><p><button>Delete everything about this person</button></p></form>`)
}

export async function saveTask(ctx, id, form) {
  const { request } = await ctx.db.one('SELECT request FROM tasks WHERE id = ?', id) ?? {}
  await answerTask(ctx, id, form.get('answer'), form.get('value'))
  if (form.get('answer') !== 'ready') return back()
  await ctx.wake?.()
  return new Response(null, { status: 303, headers: { location: `/help/${request}` } })
}

// What someone doing a human check looks at. It reloads itself until the request has moved on.
export async function helpPage(ctx, id) {
  const r = await ctx.db.one('SELECT r.*, s.name FROM requests r JOIN sites s ON s.id = r.site WHERE r.id = ?', id)
  if (!r?.person) return errorPage('That request is not here.', 404)
  const title = `Human check: ${r.name}`, reload = '<meta http-equiv="refresh" content="3">', home = '<p><a href="/">Back to the dashboard</a></p>'
  if (r.sealed_live) {
    const person = await ctx.db.one('SELECT * FROM people WHERE id = ?', r.person)
    const link = open(ctx.config.masterKey, person, r.sealed_live)
    return page(title, `${reload}<p>The form is filled in. Open it, do the check, and leave the rest alone. The pipeline sends the form by itself once the check is done.</p>
<p><a href="${esc(link)}" target="_blank" rel="noreferrer">Open the form</a></p><p>You have about 8 minutes. Do not share this link: anyone who has it can use that browser.</p>`)
  }
  if (r.status === 'ready' && r.helper_until > ctx.now()) return page(title, `${reload}<p>Filling in the form. This usually takes less than a minute.</p>`)
  if (['ready', 'submitting'].includes(r.status)) return page(title, `${reload}<p>${esc(STATUS[r.status])}.</p>`)
  const task = await ctx.db.one('SELECT id, reason FROM tasks WHERE request = ? AND done_at IS NULL', id)
  return page(title, task ? `<p>${esc(task.reason)}.</p><p><a href="/task/${task.id}">Open the question again</a></p>${home}` : `<p>Done. ${esc(STATUS[r.status])}.</p>${home}`)
}

export const forgetPage = (id) => page('Delete everything about this person?', `<p>Their details, pictures and emails are deleted, and open requests stop. This cannot be undone. Requests already sent stay in the dated record without a name.</p>
<form method="post" action="/people/${esc(id)}/forget"><input type="hidden" name="sure" value="yes"><button>Delete</button> <a href="/">Keep</a></form>`)
export async function saveForget(ctx, id, form) {
  if (form.get('sure') !== 'yes') return forgetPage(id)
  await forget(ctx, id)
  return back()
}

// A page or document as it was when it was collected
export async function savedPage(ctx, id, which) {
  const b = await ctx.db.one('SELECT page, documents FROM bumps WHERE id = ?', id)
  const saved = b && (which === 'page' ? JSON.parse(b.page ?? 'null') : JSON.parse(b.documents)[Number(which)])
  const text = saved?.file && await ctx.files.get(saved.file)
  if (!text) return errorPage('That was not saved.', 404)
  return page(saved.title || 'Saved page', `<p>${esc(saved.url)}</p><pre>${esc(text)}</pre>`)
}

export async function capturePage(ctx, id) {
  const c = await ctx.db.one('SELECT * FROM captures WHERE id = ?', id)
  const file = c && await ctx.files.get(c.file)
  if (!file) return errorPage('That picture is no longer kept.', 404)
  const person = c.person && await ctx.db.one('SELECT * FROM people WHERE id = ?', c.person)
  const image = person ? open(ctx.config.masterKey, person, file) : file
  return page(`${c.label}, ${c.at.slice(0, 16).replace('T', ' ')} UTC`, `<img alt="${esc(c.label)}" style="max-width:100%" src="data:image/jpeg;base64,${esc(image)}">`)
}
