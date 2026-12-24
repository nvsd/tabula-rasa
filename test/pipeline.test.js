import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { pretendBroker } from '../dev/pretend-broker.js'
import { broken, head } from '../src/evidence.js'
import { receive } from '../src/mail.js'
import { PERMISSION, addPerson, forget } from '../src/people.js'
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

test('a check meant for people stops the request with its reason, and staff can try again', async () => {
  const { p, site } = await start({ change: { form: 'captcha' } })
  await p.settle()
  assert.equal(site.sent.length, 0)
  assert.equal((await p.request('pretend')).proof, 'captcha')
  site.form = 'plain'
  await answerTask(p.ctx, (await p.task()).id, 'retry')
  await p.settle()
  assert.equal(site.sent.length, 1)
})

test('one job at a time per site', async () => {
  const { p } = await start()
  await addPerson(p.ctx, { ...RILEY, firstName: 'Casey' }, PERMISSION)
  const { plan } = await import('../src/queue.js')
  await plan(p.ctx)
  assert.ok(await claim(p.db, p.ctx.now()))
  assert.equal(await claim(p.db, p.ctx.now()), undefined)
})

test('a listing that comes back is sent again, and after three rounds a person decides', async () => {
  const { p, site } = await start({ change: { removes: false } })
  await p.settle()
  for (let i = 0; i < 12; i++) await p.pass(15)
  assert.equal(site.sent.length, 3)
  assert.equal((await p.task()).kind, 'keeps_returning')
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
  const dump = async () => JSON.stringify(await Promise.all(['people', 'requests', 'jobs', 'runs', 'tasks', 'events', 'evidence', 'captures'].map((t) => p.db.all(`SELECT * FROM ${t}`)))) + JSON.stringify([...p.files])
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
