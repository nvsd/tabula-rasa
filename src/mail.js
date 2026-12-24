// Email that brokers send back to a request's own address, <request id>@MAIL_DOMAIN
import PostalMime from 'postal-mime'
import { onSite } from '../engine/check.js'
import { event } from './events.js'
import { load, update } from './stages.js'
import { needPerson } from './tasks.js'
import { seal } from './vault.js'

const FINISHES = /confirm|verify|complete|opt.?out|remov|suppress|delet/i
const NOT_THESE = /unsubscribe|privacy.?policy|terms|preferences|facebook|twitter|instagram/i

export async function receive(ctx, address, raw) {
  const id = address.split('@')[0].toLowerCase()
  const it = await load(ctx, id, 'waiting_email', 'watching', 'needs_person')
  if (!it) return false
  const { r, person, script } = it
  const mail = await PostalMime.parse(raw)
  const text = mail.text ?? (mail.html ?? '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
  await ctx.db.run('INSERT INTO mails (person, request, at, sealed_text) VALUES (?, ?, ?, ?)', person.id, r.id, ctx.now(),
    seal(ctx.config.masterKey, person, `From: ${mail.from?.address ?? 'unknown'}\nSubject: ${mail.subject ?? ''}\n\n${text}`.slice(0, 50000)))
  const link = r.status === 'waiting_email' && confirmLink(mail, script.body)
  await event(ctx, 'info', 'email_received', link ? 'The site’s email arrived with its link' : 'The site sent an email', { site: r.site, request: r.id })
  // A link only counts when it leads to the broker itself, whoever the email says it is from
  if (link) await update(ctx, r, { sealed_confirm: seal(ctx.config.masterKey, person, link) })
  else if (r.status !== 'needs_person') await needPerson(ctx, r, 'read_email', 'The site wrote back, and the message may need an answer')
  return true
}

export function confirmLink({ html, text }, script) {
  const links = [...(html ?? '').matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map(([, href, words]) => ({ href: href.replaceAll('&amp;', '&'), words: words.replace(/<[^>]+>/g, ' ') }))
  for (const [href] of (text ?? '').matchAll(/https?:\/\/[^\s<>"')\]]+/g)) links.push({ href, words: '' })
  const about = ({ href, words }) => `${words} ${href}`
  const good = links.filter((l) => onSite(script, l.href) && FINISHES.test(about(l)) && !NOT_THESE.test(about(l)))
  return new Set(good.map((l) => l.href)).size === 1 ? good[0].href : null
}
