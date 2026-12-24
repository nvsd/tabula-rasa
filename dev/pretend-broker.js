// A people-search site that exists only on this machine, with the ways real ones misbehave.
// Used by the tests and by "npm run demo".
import { createServer } from 'node:http'

const START = [
  { id: 1, name: 'John Smith', age: 51, city: 'Austin', state: 'TX' }, // the control: always listed
  { id: 2, name: 'Riley Sample', age: 40, city: 'Sacramento', state: 'CA' },
]

export async function pretendBroker(id = 'pretend', { port = 0 } = {}) {
  const site = {
    people: structuredClone(START), sent: [], visits: 0,
    form: 'plain',     // plain | renamed | unlabelled | extra | terms | captcha | pick (only searches, and each record has a button)
    cards: 'result',   // class name of one search result
    answer: 'thanks',  // thanks | silent | error | state | hang | code (asks for the code it emailed, which is always 482913)
    terms: '<a href="/terms">terms</a>', moreTerms: '',
    blocked: false, formBlocked: false, removes: true, searchDown: false, perPage: 100, showsPages: true,
  }
  const html = (body, title = 'Pretend People Search') => `<!DOCTYPE html><title>${title}</title><body style="font-family:sans-serif;max-width:40rem;margin:2rem auto"><h1>Pretend People Search</h1>${body}</body>`
  const form = () => {
    if (site.form === 'pick') return html(`<h2>Find your record</h2><form method="post" action="/records"><label>First name <input id="first" name="first"></label><label>Last name <input id="last" name="last"></label><button id="look">Search</button></form>`)
    const n = { plain: ['full_name', 'email', 'listing', 'send'], renamed: ['fld_1', 'fld_2', 'fld_3', 'go'], unlabelled: ['a1', 'a2', 'a3', 'a4'] }[site.form] ?? ['full_name', 'email', 'listing', 'send']
    const label = (name, text) => site.form === 'unlabelled' ? `<p>${text.split('').join('\u200b')}</p>` : `<label for="${name}">${text}</label>`
    return html(`<h2>Remove my listing</h2><form method="post" action="/optout">
${label(n[0], 'Full name')}<br><input id="${n[0]}" name="${n[0]}" required><br>${label(n[1], 'Email address')}<br><input id="${n[1]}" name="${n[1]}" type="email" required><br>
${label(n[2], 'Listing address')}<br><input id="${n[2]}" name="${n[2]}" required><br>
${site.form === 'extra' ? '<label for="ph">Phone number</label><br><input id="ph" name="phone" required><br>' : ''}
${site.form === 'captcha' ? '<div class="g-recaptcha"><input type="hidden" name="g-recaptcha-response"><button type="button" id="human" onclick="this.previousSibling.value=\'yes\'">I am a person</button></div>' : ''}
${site.form === 'terms' ? `<label><input type="checkbox" required> I agree to the ${site.terms} and to binding arbitration</label><br>` : ''}
<button id="${n[3]}">Send my request</button></form>`)
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const reply = (body, status = 200) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(body) }
    site.visits++
    if (site.blocked || (site.formBlocked && url.pathname === '/optout')) return reply('<title>Just a moment...</title><body>Checking your browser</body>', 403)
    if (url.pathname === '/terms') return reply(html(`<h1>Terms of use</h1><p>Any dispute is settled by binding arbitration. ${site.moreTerms}</p>`))
    if (url.pathname === '/search') {
      if (site.searchDown) return reply(html('<p>No results</p>'))
      const name = url.searchParams.get('name').toLowerCase()
      const hits = site.people.filter((p) => [p.name, p.relative].some((n) => n?.toLowerCase() === name))
      const at = Number(url.searchParams.get('page') ?? 1), pages = Math.ceil(hits.length / site.perPage)
      const more = `<p><span class="total">${hits.length} people found</span> ${site.showsPages ? Array.from({ length: pages }, (_, i) => `<a class="page" href="/search?name=${encodeURIComponent(name)}&page=${i + 1}">${i + 1}</a>`).join(' ') : ''}</p>`
      return reply(html(more + hits.slice((at - 1) * site.perPage, at * site.perPage).map((p) => `<div class="${site.cards}"><h3><a href="/person/${p.id}">${p.name}</a></h3><p>Age ${p.age}</p><p>${p.city}, ${p.state}</p>${p.relative ? `<p>Related to ${p.relative}</p>` : ''}</div>`).join('')))
    }
    if (url.pathname === '/confirm') { site.confirmed = url.searchParams.get('k'); return reply(html('<p>Thank you, your request has been received.</p>')) }
    if (!['/optout', '/records', '/remove', '/code'].includes(url.pathname)) return reply(html('<p>Nothing here</p>'), 404)
    if (req.method === 'GET') return reply(form())
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      const given = Object.fromEntries(new URLSearchParams(body))
      const thanks = '<p>Thank you. Your request has been received.</p>'
      if (url.pathname === '/records') {
        const hits = site.people.filter((p) => p.name.toLowerCase() === `${given.first} ${given.last}`.toLowerCase())
        return reply(html(hits.length ? hits.map((p) => `<div class="record"><b>${p.name}</b><p>${p.city}, ${p.state}</p><form method="post" action="/remove"><input type="hidden" name="id" value="${p.id}"><button>Remove my data</button></form></div>`).join('') : '<p>No data was found</p>'))
      }
      if (url.pathname === '/code') {
        site.codes = [...site.codes ?? [], given.code]
        if (given.code !== '482913') return reply(html('<p role="alert">Wrong code</p>'))
        site.people = site.people.filter((p) => p.name !== 'Riley Sample')
        return reply(html(thanks))
      }
      site.sent.push(given)
      if (url.pathname === '/remove') { site.people = site.people.filter((p) => String(p.id) !== given.id); return reply(html(thanks)) }
      if (site.answer === 'code') return reply(html('<p>We emailed you a code.</p><form method="post" action="/code"><label>Enter the code <input name="code"></label><button>Verify</button></form>'))
      if (site.form === 'captcha' && !given['g-recaptcha-response']) return reply(form().replace('<form', '<p role="alert">Show us you are a person</p><form'))
      if (site.answer === 'hang') return // takes the request and never answers
      if (site.answer === 'error') return reply(form().replace('<form', '<p role="alert">Something is wrong with your request</p><form'))
      if (site.answer === 'state') return reply(html('<p>Opt-out requests are only available to residents of California, Texas and Virginia.</p>'))
      if (site.removes) site.people = site.people.filter((p) => !Object.values(given).some((v) => v.endsWith(`/person/${p.id}`)))
      reply(html(site.answer === 'silent' ? '<p>Home</p>' : '<p>Thank you. Your request has been received.</p>'))
    })
  })
  await new Promise((done) => server.listen(port, 'localhost', done))
  const origin = `http://localhost:${server.address().port}`
  const script = {
    id, name: `Pretend ${id}`, version: 1, start: `${origin}/optout`, hosts: ['localhost'], submitDoes: 'sends the request', after: 'sent', asks: 'opt_out',
    search: { url: `${origin}/search?name={firstName}+{lastName}`, card: ['.result'], name: 'h3', link: 'h3 a', next: '.page', total: '.total', control: { firstName: 'John', lastName: 'Smith', city: 'Austin', state: 'TX' } },
    steps: [
      { op: 'fill', find: ['#full_name'], means: 'full name', field: 'fullName' },
      { op: 'fill', find: ['#email'], means: 'email address', field: 'email' },
      { op: 'fill', find: ['#listing'], means: 'listing address', field: 'listingUrl' },
      { op: 'submit', find: ['#send'], means: 'send my request' },
    ],
  }
  return { site, script, origin, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done) }) }
}
