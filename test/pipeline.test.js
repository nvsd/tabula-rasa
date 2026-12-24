import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { pretendBroker } from '../dev/pretend-broker.js'
import { pick } from '../src/agents.js'
import { broken, head } from '../src/evidence.js'
import { emailedCode, receive } from '../src/mail.js'
import { PERMISSION, addPerson, forget } from '../src/people.js'
import { decideBump } from '../src/bumps.js'
import { answerTask } from '../src/tasks.js'
import { later } from '../src/time.js'
import { rows } from '../src/view.js'
import { claim } from '../src/queue.js'
import { makePipeline } from './setup.js'

const RILEY = { firstName: 'Riley', lastName: 'Sample', city: 'Sacramento', state: 'CA', email: 'riley@example.com', age: '40' }
const open = []
afterEach(async () => { for (const x of open.splice(0)) await x.close() })

async function start({ change = {}, script = {}, who = RILEY, ...options } = {}) {
  const broker = await pretendBroker()
  Object.assign(broker.site, change)
  const p = await makePipeline({ sites: [{ ...broker.script, ...script }], ...options })
  open.push(p, broker)
  if (who) await addPerson(p.ctx, who, PERMISSION)
  return { p, site: broker.site, script: broker.script, origin: broker.origin }
}

test('a listing is found, sent once, rechecked and only then called gone', async () => {
  const { p, site, origin } = await start()
  await p.settle()
  assert.equal(site.sent.length, 1)
  assert.equal(site.sent[0].listing, `${origin}/person/2`)
  let r = await p.request('pretend')
  assert.deepEqual([r.status, r.proof], ['watching', 'submitted'])
  assert.equal(JSON.parse(r.law).due, '2026-09-22') // 15 business days in California
  await p.pass(3)
  assert.equal((await p.request('pretend')).proof, 'gone_so_far')
  await p.pass(11); await p.pass(31)
  r = await p.request('pretend')
  assert.equal(r.proof, 'verified_gone')
  assert.equal(JSON.parse(r.law).status, 'done')
  assert.equal(site.sent.length, 1)
  assert.equal(await broken(p.db, await head(p.db)), null)
})

test('nothing is sent for someone who is not listed, and the site is searched again later', async () => {
  const { p, site } = await start({ who: { ...RILEY, firstName: 'Nobody' } })
  await p.settle()
  assert.equal(site.sent.length, 0)
  assert.equal((await p.request('pretend')).status, 'not_listed')
  site.people.push({ id: 9, name: 'Nobody Sample', age: 40, city: 'Sacramento', state: 'CA' })
  await p.pass(91)
  assert.equal(site.sent.length, 1)
})

test('someone who only has them as a relative is not a match', async () => {
  const { p, site, origin } = await start()
  site.people.unshift({ id: 4, name: 'Casey Other', relative: 'Riley Sample', age: 40, city: 'Sacramento', state: 'CA' })
  await p.settle()
  assert.deepEqual(site.sent.map((x) => x.listing), [`${origin}/person/2`])
})

test('two people with the same name wait for a person to choose', async () => {
  const { p, site, origin } = await start()
  site.people.push({ id: 3, name: 'Riley Sample', age: 40, city: 'Sacramento', state: 'CA' })
  await p.settle()
  assert.equal(site.sent.length, 0)
  const task = await p.task()
  assert.equal(task.kind, 'choose_match')
  await answerTask(p.ctx, task.id, 'pick', '1')
  await p.settle()
  assert.equal(site.sent[0].listing, `${origin}/person/3`)
  // The namesake who is still listed does not count as the listing coming back
  await p.pass(3)
  assert.equal((await p.request('pretend')).proof, 'gone_so_far')
  await p.pass(50)
  assert.equal(site.sent.length, 1)
})

test('a worker that dies after the click never sends twice', async () => {
  const { p, site } = await start({ change: { answer: 'hang', removes: false } })
  await p.settle()
  assert.equal(site.sent.length, 1)
  assert.equal((await p.events('maybe_submitted')).length, 1)

  // The same, but the whole worker is gone before it could write anything down
  await p.db.run("UPDATE requests SET status = 'submitting', submitted_at = NULL")
  await p.db.run("INSERT INTO jobs (kind, subject, site, state, run_at, attempts, lease_until, created_at) SELECT 'submit', id, site, 'running', ?, 1, ?, ? FROM requests", p.ctx.now(), later(p.ctx.now(), 60000), p.ctx.now())
  await p.settle()
  assert.equal((await p.request('pretend')).status, 'submitting') // may still be alive
  await p.pass(0.05)
  assert.equal((await p.request('pretend')).status, 'watching')
  assert.equal(site.sent.length, 1)
})

const captcha = async (options) => {
  const it = await start({ change: { form: 'captcha' }, ...options })
  await it.p.settle()
  return it
}
const obstacles = (p) => p.db.all('SELECT DISTINCT kind FROM obstacles').then((list) => list.map((o) => o.kind))

test('a human check pauses the request, and it carries on once a person has done it', async () => {
  const { p, site } = await captcha()
  assert.equal(site.sent.length, 0)
  assert.equal((await p.task()).kind, 'captcha')
  assert.deepEqual(await obstacles(p), ['captcha'])
  await p.pass(1)
  assert.equal(site.sent.length, 0)

  // Someone says they are ready. The person's side of the running browser is played by the test.
  let page, shown
  p.ctx.browser.liveView = async (live) => { page = live; return 'https://live.example/secret' }
  const { id } = await p.task()
  await answerTask(p.ctx, id, 'ready')
  const running = p.settle()
  while (!(shown = (await p.request('pretend')).sealed_live)) await new Promise((done) => setTimeout(done, 50))
  assert.ok(!shown.includes('live.example'))
  await page.click('#send') // pressing it for the pipeline does nothing
  await page.waitForTimeout(200)
  assert.equal(site.sent.length, 0)
  await page.click('#human')
  await running
  assert.equal(site.sent.length, 1)
  assert.equal(site.sent[0].full_name, 'Riley Sample')
  const r = await p.request('pretend')
  assert.deepEqual([r.status, r.sealed_live, r.helper_until], ['watching', null, null])
})

test('another agent can be put in charge of human checks, and a person is still there when it fails', async () => {
  const seen = []
  const agent = { attended: false, async work({ page, site, solved }) { seen.push(site); await page.click('#human'); await solved(1000) } }
  const { p, site } = await captcha({ who: null })
  p.ctx.captchaAgent = agent
  await addPerson(p.ctx, RILEY, PERMISSION)
  await p.settle()
  assert.deepEqual(seen, ['pretend'])
  assert.equal(site.sent.length, 1)

  // One that claims to be done, tries to press the button and then breaks
  p.ctx.captchaAgent = { attended: false, async work({ page }) { await page.evaluate(() => document.querySelector('form').submit()); throw new Error('Riley Sample') } }
  await addPerson(p.ctx, { ...RILEY, email: 'riley2@example.com' }, PERMISSION)
  site.people.push({ id: 5, name: 'Riley Sample', age: 40, city: 'Sacramento', state: 'CA' })
  await p.settle()
  assert.equal(site.sent.length, 1)
  assert.equal((await p.task()).kind, 'captcha')
  assert.ok(!(await p.events('captcha_agent_failed'))[0].text.includes('Riley'))
  assert.throws(() => pick('captcha', 'nobody'), /Choose one of: person/)
})

test('a site whose form cannot be used gets an email, only when that is switched on', async () => {
  const mails = [], script = { email: 'privacy@broker.example' }
  const sendEmail = async (m) => { mails.push(m) }
  const off = await captcha({ script, config: { mailDomain: 'mail.example' }, sendEmail })
  assert.equal(mails.length, 0)
  assert.equal((await off.p.task()).kind, 'captcha')

  const { p, site, origin } = await captcha({ script, config: { mailDomain: 'mail.example', sendEmail: true }, sendEmail })
  const r = await p.request('pretend')
  assert.deepEqual([mails.length, site.sent.length, r.status, r.proof], [1, 0, 'watching', 'submitted'])
  assert.deepEqual([mails[0].to, mails[0].from], ['privacy@broker.example', `${r.id}@mail.example`])
  for (const part of ['Riley Sample', `${origin}/person/2`, PERMISSION]) assert.ok(mails[0].text.includes(part), part)
  assert.ok(!mails[0].text.includes('riley@example.com'))
  assert.equal((await p.db.one('SELECT kind FROM evidence')).kind, 'emailed')
  assert.deepEqual(await obstacles(p), ['captcha'])

  // Turned down before it left: a person takes over. No clear answer: it may have gone out, so it is not repeated.
  const no = await captcha({ script, config: { mailDomain: 'mail.example', sendEmail: true }, sendEmail: async () => { throw Object.assign(new Error('no'), { code: 'E_SENDER_NOT_VERIFIED' }) } })
  assert.equal((await no.p.task()).kind, 'captcha')
  let tries = 0
  const lost = await captcha({ script, config: { mailDomain: 'mail.example', sendEmail: true }, sendEmail: async () => { tries++; throw new Error('connection lost') } })
  await lost.p.pass(0.1)
  assert.deepEqual([tries, (await lost.p.request('pretend')).status], [1, 'watching'])
})

test('further pages of results are read, and a name on a page we cannot reach is never called missing', async () => {
  const crowd = Array.from({ length: 7 }, (_, i) => ({ id: 20 + i, name: 'Riley Sample', age: 70, city: 'Fresno', state: 'NV' }))
  const people = [{ id: 1, name: 'John Smith', age: 51, city: 'Austin', state: 'TX' }, ...crowd, { id: 2, name: 'Riley Sample', age: 40, city: 'Sacramento', state: 'CA' }]
  const all = await start({ change: { people, perPage: 3 } })
  await all.p.settle()
  assert.equal(all.site.sent.length, 1)

  const some = await start({ change: { people, perPage: 3, showsPages: false } })
  await some.p.settle()
  assert.equal(some.site.sent.length, 0)
  assert.equal((await some.p.task()).kind, 'find_listing')
})

test('one job at a time per site', async () => {
  const { p } = await start()
  await addPerson(p.ctx, { ...RILEY, firstName: 'Casey' }, PERMISSION)
  const { plan } = await import('../src/queue.js')
  await plan(p.ctx)
  assert.ok(await claim(p.db, p.ctx.now()))
  assert.equal(await claim(p.db, p.ctx.now()), undefined)
})

test('a listing that stays up is sent again every round, and somebody is told after three', async () => {
  const { p, site } = await start({ change: { removes: false } })
  await p.settle()
  for (let i = 0; i < 13; i++) await p.pass(15)
  assert.equal(site.sent.length, 5)
  assert.equal(await p.task(), undefined)
  assert.equal((await p.events('keeps_returning')).length, 1)
  assert.ok((await p.events('overdue')).length >= 1)
})

test('a recheck proves nothing when the site search is broken', async () => {
  const { p, site } = await start()
  await p.settle()
  site.searchDown = true
  await p.pass(3)
  const r = await p.request('pretend')
  assert.equal(r.proof, 'submitted')
  assert.ok((await p.db.one('SELECT search_paused FROM sites')).search_paused)
  site.searchDown = false
  await p.pass(1)
  assert.equal((await p.request('pretend')).proof, 'gone_so_far')
})

test('a state refusal is its own answer and never starts a repair', async () => {
  const people = [{ id: 1, name: 'John Smith', age: 51, city: 'Austin', state: 'TX' }, { id: 2, name: 'Riley Sample', age: 40, city: 'Albany', state: 'NY' }]
  const { p } = await start({ change: { answer: 'state', people }, who: { ...RILEY, city: 'Albany', state: 'NY' } })
  await p.settle()
  assert.equal((await p.request('pretend')).proof, 'refused_state')
  assert.equal((await p.task()).kind, 'refused_state')
  assert.equal((await p.events('paused')).length, 0)
  assert.equal((await rows(p.ctx, 'x')).requests[0].proof, 'Refused: state not covered')
})

test('a refused form is retried, then handed to a person', async () => {
  const { p, site } = await start({ change: { answer: 'error' } })
  for (let i = 0; i < 4; i++) await p.pass(0.1)
  assert.equal((await p.task()).kind, 'not_accepted')
  assert.equal(site.sent.length, 3)
})

test('a blocked site is left alone for longer each time', async () => {
  const { p, site } = await start({ change: { blocked: true } })
  await p.settle()
  const visits = site.visits
  await p.pass(0.02)
  assert.equal(site.visits, visits)
  assert.equal((await p.db.one('SELECT blocks FROM sites')).blocks, 1)
  site.blocked = false
  await p.pass(0.1)
  assert.equal(site.sent.length, 1)
})

test('an emailed link finishes the request, and only when it leads to the broker', async () => {
  const { p, site, origin } = await start({ script: { after: 'email_link' }, config: { mailDomain: 'mail.example' } })
  await p.settle()
  const r = await p.request('pretend')
  assert.equal(r.status, 'waiting_email')
  assert.equal(site.sent[0].email, `${r.id}@mail.example`)
  const mail = (link) => `From: broker@x.example\r\nTo: ${r.id}@mail.example\r\nSubject: Confirm\r\nContent-Type: text/html\r\n\r\n<a href="${link}">Confirm my opt-out</a>`
  assert.equal(await receive(p.ctx, 'nobody@mail.example', mail(origin)), false)
  await receive(p.ctx, `${r.id}@mail.example`, mail(`${origin}/confirm?k=42`))
  await p.settle()
  assert.equal(site.confirmed, '42')
  assert.equal((await p.request('pretend')).status, 'watching')
  const { confirmLink } = await import('../src/mail.js')
  assert.equal(confirmLink({ html: '<a href="https://evil.example/confirm">Confirm</a>' }, { hosts: ['broker.example'] }), null)
})

test('nothing personal is stored in the open, and forgetting someone makes it unreadable', async () => {
  const { p } = await start()
  await p.settle(); await p.pass(3)
  const dump = async () => JSON.stringify(await Promise.all(['people', 'requests', 'jobs', 'runs', 'tasks', 'events', 'evidence', 'captures', 'obstacles'].map((t) => p.db.all(`SELECT * FROM ${t}`)))) + JSON.stringify([...p.files])
  for (const secret of ['Riley', 'Sample', 'riley@example.com', 'Sacramento', '/person/2']) assert.ok(!(await dump()).includes(secret), secret)
  assert.ok(!JSON.stringify(await rows(p.ctx, 'x')).includes('Riley'))
  const mine = [...p.files.keys()].filter((k) => k.startsWith('people/'))
  assert.ok(mine.length >= 2)
  await forget(p.ctx, (await p.db.one('SELECT id FROM people')).id)
  assert.equal([...p.files.keys()].filter((k) => k.startsWith('people/')).length, 0)
  assert.equal(await broken(p.db), null)
  await p.pass(30)
  assert.equal((await p.request('pretend')).status, 'stopped')
})

const mailTo = (r, text) => `From: broker@x.example\r\nTo: ${r.id}@mail.example\r\nSubject: Your request\r\nContent-Type: text/plain\r\n\r\n${text}`

test('a form that only searches is used to find, remove and recheck a record', async () => {
  const script = {
    after: 'choose_record', search: { card: ['.record'], name: 'b', none: 'No data was found', control: { firstName: 'John', lastName: 'Smith', city: 'Austin', state: 'TX' } },
    steps: [{ op: 'fill', find: ['#first'], means: 'first name', field: 'firstName' }, { op: 'fill', find: ['#last'], means: 'last name', field: 'lastName' }, { op: 'submit', find: ['#look'], means: 'search' }],
  }
  const { p, site } = await start({ change: { form: 'pick' }, script })
  site.people.push({ id: 7, name: 'Riley Sample', age: 40, city: 'Fresno', state: 'CA' })
  await p.settle()
  assert.deepEqual(site.sent, [{ id: '2' }])
  await p.pass(3); await p.pass(45)
  assert.equal((await p.request('pretend')).proof, 'verified_gone')
  assert.equal(site.sent.length, 1)

  // Nobody wrote down what the records look like, so they are worked out from the name
  const plain = await start({ change: { form: 'pick' }, script: { ...script, search: undefined } })
  await plain.p.settle()
  assert.deepEqual(plain.site.sent, [{ id: '2' }])
  await addPerson(plain.p.ctx, { ...RILEY, firstName: 'Nobody' }, PERMISSION)
  await plain.p.ctx.db.run("UPDATE requests SET status = 'stopped' WHERE status = 'watching'")
})

test('an emailed code is typed into the page that asked for it', async () => {
  const { p, site } = await start({ change: { answer: 'code' }, script: { after: 'email_code' }, config: { mailDomain: 'mail.example' }, who: null })
  await addPerson(p.ctx, RILEY, PERMISSION)
  const running = p.settle()
  let r
  while ((r = await p.request('pretend')).status !== 'waiting_email') await new Promise((done) => setTimeout(done, 50))
  await receive(p.ctx, `${r.id}@mail.example`, mailTo(r, 'Your verification code is 482913. It works for 10 minutes. Call 555-0100 for help.'))
  await running
  assert.deepEqual(site.codes, ['482913'])
  assert.equal(site.sent.length, 1)
  r = await p.request('pretend')
  assert.deepEqual([r.status, r.proof, r.sealed_confirm], ['watching', 'submitted', null])
  assert.equal(await p.task(), undefined)
})

test('codes are read from emails, and other numbers are not', () => {
  assert.equal(emailedCode('Your code: 1234'), '1234')
  assert.equal(emailedCode('Use passcode AB12CD to finish. © 2026 Example'), 'AB12CD')
  assert.equal(emailedCode('Code: 772211\nRequested in 2026'), '772211')
  assert.equal(emailedCode('Thanks for writing. Our office is at 1200 Main Street, 94105'), null)
})

test('a site that cannot be searched still gets the request, and an email from a site does not hold up the rechecks', async () => {
  const steps = [{ op: 'fill', find: ['#full_name'], means: 'full name', field: 'fullName' }, { op: 'fill', find: ['#email'], means: 'email', field: 'email' }, { op: 'fill', find: ['#listing'], means: 'listing', text: 'my listing' }, { op: 'submit', find: ['#send'], means: 'send' }]
  const { p, site } = await start({ script: { search: undefined, steps }, config: { mailDomain: 'mail.example' } })
  await p.settle()
  assert.equal(site.sent.length, 1)
  let r = await p.request('pretend')
  assert.equal(r.status, 'watching')
  await receive(p.ctx, `${r.id}@mail.example`, mailTo(r, 'We are looking into it.'))
  const task = await p.task()
  assert.equal(task.kind, 'read_email')
  assert.equal((await p.request('pretend')).status, 'watching')
  await answerTask(p.ctx, task.id, 'wait')
  await p.pass(3)
  assert.equal((await p.request('pretend')).proof, 'cannot_verify')
})

test('a site that keeps blocking the browser gets an email instead, when that is on', async () => {
  const mails = []
  const { p } = await start({ change: { blocked: true }, script: { email: 'privacy@broker.example' }, config: { mailDomain: 'mail.example', sendEmail: true }, sendEmail: async (m) => { mails.push(m) } })
  for (let i = 0; i < 6; i++) await p.pass(1.1)
  assert.equal(mails.length, 1)
  assert.equal((await p.request('pretend')).status, 'watching')
})

test('a form with terms is sent only after a person accepted them', async () => {
  const script = { steps: [{ op: 'fill', find: ['#full_name'], means: 'full name', field: 'fullName' }, { op: 'fill', find: ['#email'], means: 'email', field: 'email' }, { op: 'fill', find: ['#listing'], means: 'listing', field: 'listingUrl' }, { op: 'terms', find: ['input[type=checkbox]'], means: 'terms' }, { op: 'submit', find: ['#send'], means: 'send' }] }
  const { p, site } = await start({ change: { form: 'terms' }, script })
  await p.settle()
  assert.equal(site.sent.length, 0)
  assert.equal((await p.task()).kind, 'terms')
  const bump = await p.db.one("SELECT * FROM bumps WHERE kind = 'terms'")
  await assert.rejects(decideBump(p.ctx, bump.id, 'accepted', 'other wording'), /changed while you were reading/)
  await decideBump(p.ctx, bump.id, 'accepted', bump.wording_mark)
  await p.settle()
  assert.equal(site.sent.length, 1) // the request that was waiting

  // Other wording needs another decision, even for a request that is already on its way
  site.terms = 'new terms'
  site.people.push({ id: 7, name: 'Casey Sample', age: 40, city: 'Sacramento', state: 'CA' })
  await addPerson(p.ctx, { ...RILEY, firstName: 'Casey' }, PERMISSION)
  await p.settle()
  assert.equal(site.sent.length, 1)
  assert.equal((await p.events('terms_changed')).length, 1)
  assert.match((await p.task()).reason, /changed since/)
})

test('a job that keeps failing is never given up, and somebody is told', async () => {
  const { p, site } = await start()
  const { open: openPage } = p.ctx.browser
  p.ctx.browser.open = async () => { throw new Error('no browser') }
  for (let i = 0; i < 8; i++) await p.pass(0.3)
  assert.ok((await p.events('job_failed')).length >= 1)
  p.ctx.browser.open = openPage
  await p.pass(0.3)
  assert.equal(site.sent.length, 1)
})
