// Email that brokers send back to a request's own address, <request id>@MAIL_DOMAIN
import PostalMime from 'postal-mime'
import { onSite } from '../engine/check.js'
import { event } from './events.js'
import { load, update } from './stages.js'
import { showEmail } from './tasks.js'
import { seal } from './vault.js'

const FINISHES = /confirm|verify|complete|opt.?out|remov|suppress|delet/i
const NOT_THESE = /unsubscribe|privacy.?policy|terms|preferences|facebook|twitter|instagram/i

export async function receive(ctx, address, raw) {
  const id = address.split('@')[0].toLowerCase()
  // An answer can arrive before the page that asked for it has finished loading
  const it = await load(ctx, id, 'submitting', 'waiting_email', 'watching', 'needs_person')
  if (!it) return false
  const { r, person, script } = it
  const mail = await PostalMime.parse(raw)
  const text = mail.text ?? (mail.html ?? '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
  await ctx.db.run('INSERT INTO mails (person, request, at, sealed_text) VALUES (?, ?, ?, ?)', person.id, r.id, ctx.now(),
    seal(ctx.config.masterKey, person, `From: ${mail.from?.address ?? 'unknown'}\nSubject: ${mail.subject ?? ''}\n\n${text}`.slice(0, 50000)))
  const late = r.status === 'needs_person' && await ctx.db.one("SELECT id FROM tasks WHERE request = ? AND kind = 'email_step' AND done_at IS NULL", r.id)
  const wanted = late || ['submitting', 'waiting_email'].includes(r.status) ? script.body.after : null
  // A link only counts when it leads to the broker itself, whoever the email says it is from
  const link = wanted === 'email_link' ? confirmLink(mail, script.body) : null
  const code = wanted === 'email_code' ? emailedCode(`${mail.subject ?? ''}\n${text}`) : null
  const found = link ? 'The site’s email arrived with its link' : code ? 'The site’s email arrived with its code' : null
  await event(ctx, 'info', 'email_received', found ?? 'The site sent an email', { site: r.site, request: r.id })
  if (found) {
    await update(ctx, r, { sealed_confirm: seal(ctx.config.masterKey, person, link ? { link } : { code }), ...(late && { status: 'waiting_email', proof: 'not_submitted' }) })
    if (late) await ctx.db.run("UPDATE tasks SET done_at = ?, answer = 'arrived' WHERE id = ?", ctx.now(), late.id)
  } else await showEmail(ctx, r, 'The site wrote back, and the message may need an answer')
  return true
}

// The one code in the message: 4 to 8 digits, or capitals and digits mixed, near a word that says it is a code
export function emailedCode(text) {
  const near = [...text.matchAll(/\b(?:code|pin|passcode|password)\b/gi)].map((m) => text.slice(Math.max(0, m.index - 80), m.index + 120))
  const inOne = (s) => (s.match(/(?<![\w#./-])(?:\d{4,8}|(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z\d]{4,8})(?![\w/-]|\.\d)/g) ?? [])
  const codes = new Set(near.flatMap(inOne))
  if (codes.size === 1) return [...codes][0]
  // Several numbers: the one right after "code is" or "code:"
  return text.match(/\b(?:code|pin|passcode)\b(?:\s+is)?\s*:?\s*([A-Z\d]{4,8})\b/i)?.[1].match(/^(?=.*\d)[A-Z\d]+$/)?.[0] ?? null
}

export function confirmLink({ html, text }, script) {
  const links = [...(html ?? '').matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map(([, href, words]) => ({ href: href.replaceAll('&amp;', '&'), words: words.replace(/<[^>]+>/g, ' ') }))
  for (const [href] of (text ?? '').matchAll(/https?:\/\/[^\s<>"')\]]+/g)) links.push({ href, words: '' })
  const about = ({ href, words }) => `${words} ${href}`
  const good = links.filter((l) => onSite(script, l.href) && FINISHES.test(about(l)) && !NOT_THESE.test(about(l)))
  return new Set(good.map((l) => l.href)).size === 1 ? good[0].href : null
}
