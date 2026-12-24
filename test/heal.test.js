import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { pretendBroker } from '../dev/pretend-broker.js'
import { PERMISSION, addPerson } from '../src/people.js'
import { current, decide } from '../src/scripts.js'
import { makePipeline } from './setup.js'

const RILEY = { firstName: 'Riley', lastName: 'Sample', city: 'Sacramento', state: 'CA', email: 'riley@example.com', phone: '9165550100' }
const open = []
afterEach(async () => { for (const x of open.splice(0)) await x.close() })

// A site that worked yesterday, then changed
async function start({ change, model = null, people = 1, script, before, ...rest }) {
  const broker = await pretendBroker()
  Object.assign(broker.site, before)
  const p = await makePipeline({ sites: [{ ...broker.script, ...script }], model, ...rest })
  open.push(p, broker)
  await p.settle()
  Object.assign(broker.site, change)
  for (let i = 0; i < people; i++) {
    const firstName = ['Riley', 'Casey', 'Morgan', 'Jamie'][i]
    if (i) broker.site.people.push({ id: 10 + i, name: `${firstName} Sample`, age: 40, city: 'Sacramento', state: 'CA' })
    await addPerson(p.ctx, { ...RILEY, firstName }, PERMISSION)
  }
  return { p, site: broker.site }
}
const pretendModel = (answers) => {
  const asked = []
  const on = (name, make) => async (...args) => { asked.push({ name, args: JSON.stringify(args) }); return make(...args) }
  return {
    asked, findField: on('findField', answers.findField ?? (() => null)), writeScript: on('writeScript', answers.writeScript ?? (() => null)),
    readFields: on('readFields', answers.readFields ?? ((site, html, selectors) => new Map(selectors.map((s) => [s, answers.holds?.[s] ?? 'other'])))),
  }
}
const UNLABELLED = { '#a1': 'fullName', '#a2': 'email', '#a3': 'listingUrl', '#a4': 'submit_button' }
const moved = ({ step }) => ['#a1', '#a2', '#a3', '#a4'][step]

test('renamed fields are repaired by label, tried on real requests, then made live', async () => {
  const { p, site } = await start({ change: { form: 'renamed' }, people: 3 })
  await p.settle()
  assert.equal(site.sent.length, 3)
  assert.ok(site.sent.every((s) => s.fld_1 && s.fld_2 === 'riley@example.com' && s.fld_3))
  const script = await current(p.db, 'pretend')
  assert.deepEqual([script.version, script.status], [2, 'live'])
  assert.equal((await p.events('trial_started')).length, 1)
})

test('without labels the model finds the fields, and a second reading has to agree', async () => {
  const model = pretendModel({ findField: moved, holds: UNLABELLED })
  const { p, site } = await start({ change: { form: 'unlabelled' }, model })
  await p.settle()
  assert.deepEqual([site.sent[0].a1, site.sent[0].a2], ['Riley Sample', 'riley@example.com'])
  assert.ok(!JSON.stringify(model.asked).match(/Riley|riley@/), 'the model never sees a customer')
})

test('a repair that puts details in the wrong field is thrown away, and nothing is sent', async () => {
  const model = pretendModel({ findField: ({ step }) => ['#a2', '#a1', '#a3', '#a4'][step], holds: UNLABELLED })
  const { p, site } = await start({ change: { form: 'unlabelled' }, model })
  await p.settle()
  assert.equal(site.sent.length, 0)
  assert.equal((await current(p.db, 'pretend')).version, 1)
  for (let i = 0; i < 3; i++) await p.pass(1.1)
  assert.equal((await p.events('repair_failed')).at(2).level, 'alert')
  // Once the site is back to normal, the waiting request goes out by itself
  site.form = 'plain'
  await p.pass(1.1)
  assert.equal(site.sent.length, 1)
})

test('a trial that fails on a real request is rolled back at once', async () => {
  const model = pretendModel({ findField: moved, holds: UNLABELLED })
  const { p, site } = await start({ change: { form: 'unlabelled', answer: 'error' }, model })
  await p.settle()
  assert.ok(site.sent.length <= 1)
  assert.equal((await p.db.one('SELECT status FROM scripts WHERE version = 2')).status, 'rejected')
  assert.ok((await p.events('rolled_back')).length)
})

const withPhone = () => {
  const steps = [['fill', '#full_name', 'full name', 'fullName'], ['fill', '#email', 'email', 'email'], ['fill', '#listing', 'listing', 'listingUrl'], ['fill', '#ph', 'phone number', 'phone'], ['submit', '#send', 'send']]
    .map(([op, find, means, field]) => ({ op, find: [find], means, ...(field && { field }) }))
  return { after: 'sent', asks: 'opt_out', submitDoes: 'sends it', steps }
}
const asksForPhone = async (holds) => {
  const model = pretendModel({ writeScript: withPhone, holds })
  // The required phone box makes the old script fail when the site's own check refuses it, so break a field as well
  const { p, site } = await start({ change: { form: 'extra' }, model })
  await p.db.run("UPDATE scripts SET body = replace(body, '#full_name', '#gone') WHERE site = 'pretend'")
  await p.db.run("UPDATE scripts SET body = replace(body, 'means\":\"full name', 'means\":\"something else entirely')")
  await p.settle()
  return { p, site }
}

test('a form that asks for something new is rewritten and tried without anyone, when a second reading agrees', async () => {
  const { p, site } = await asksForPhone({ '#full_name': 'fullName', '#email': 'email', '#listing': 'listingUrl', '#ph': 'phone', '#send': 'submit_button' })
  assert.equal(site.sent[0].phone, '9165550100')
  assert.equal((await current(p.db, 'pretend')).status, 'trial')
  assert.equal((await p.events('approval_needed')).length, 0)
})

test('when the second reading disagrees, a rewritten form waits for a person', async () => {
  const { p, site } = await asksForPhone({})
  assert.equal(site.sent.length, 0)
  const proposed = await p.db.one("SELECT version FROM scripts WHERE status = 'proposed'")
  assert.ok(proposed)
  assert.equal((await p.events('approval_needed'))[0].level, 'alert')
  assert.equal((await p.db.one("SELECT status FROM scripts WHERE version = 1")).status, 'live')
  await decide(p.ctx, 'pretend', proposed.version, true)
  await p.settle()
  assert.equal(site.sent[0].phone, '9165550100')
  assert.equal((await current(p.db, 'pretend')).status, 'trial')
})

test('a new agreement on the form is reported and stops only the requests that would accept it', async () => {
  const { p, site } = await start({ change: { form: 'terms' } })
  await p.settle()
  assert.equal((await p.events('terms_changed')).length, 1)
  assert.equal((await p.db.one('SELECT stopped FROM sites')).stopped, null)
  assert.equal((await p.task()).kind, 'terms')
  assert.equal(site.sent.length, 0)
})

test('search results that moved are found again from a name that is always listed', async () => {
  const { p, site } = await start({ change: { cards: 'person-row' } })
  await p.settle()
  assert.equal(site.sent.length, 1)
  assert.deepEqual((await current(p.db, 'pretend')).body.search.card, ['div.person-row'])
})

test('a site that quietly stops accepting requests is reported once and keeps running', async () => {
  const { p } = await start({ change: {}, people: 0 })
  const run = (status) => p.db.run("INSERT INTO runs (site, version, part, rehearsal, status, at) VALUES ('pretend', 1, 'submit', 0, ?, ?)", status, p.ctx.now())
  for (let i = 0; i < 8; i++) await run('accepted')
  for (let i = 0; i < 4; i++) await run('unclear')
  open.at(-1).site.answer = 'silent'
  await addPerson(p.ctx, RILEY, PERMISSION)
  await p.settle()
  await addPerson(p.ctx, { ...RILEY, firstName: 'John', lastName: 'Smith', city: 'Austin', state: 'TX' }, PERMISSION)
  await p.settle()
  assert.equal((await p.events('stopped_accepting')).length, 1)
  assert.equal((await p.db.one('SELECT stopped FROM sites')).stopped, null)
  assert.equal((await p.request('pretend')).status, 'watching')
})

test('a form that cannot be opened is searched and written to, and learned once it opens', async () => {
  const mails = []
  const written = { after: 'sent', asks: 'opt_out', submitDoes: 'sends it', steps: [
    { op: 'fill', find: ['#full_name'], means: 'full name', field: 'fullName' }, { op: 'fill', find: ['#email'], means: 'email', field: 'email' },
    { op: 'fill', find: ['#listing'], means: 'listing', field: 'listingUrl' }, { op: 'submit', find: ['#send'], means: 'send' }] }
  const model = pretendModel({ writeScript: () => written, holds: { '#full_name': 'fullName', '#email': 'email', '#listing': 'listingUrl', '#send': 'submit_button' } })
  const { p, site } = await start({ before: { formBlocked: true }, model, script: { closed: 'A bot check', steps: [], email: 'privacy@broker.example' }, config: { mailDomain: 'mail.example', sendEmail: true }, sendEmail: async (m) => { mails.push(m) } })
  await p.settle()
  assert.equal(mails.length, 1)
  assert.match(mails[0].text, /Listing: http/)
  assert.equal(site.sent.length, 0)
  const row = await p.db.one('SELECT * FROM sites')
  assert.deepEqual([row.blocks, row.hold_until, row.form_paused], [0, null, null]) // the search goes on working

  site.formBlocked = false
  await p.pass(1.1)
  assert.equal((await current(p.db, 'pretend')).body.steps.length, 4)
  assert.equal((await current(p.db, 'pretend')).status, 'trial')
})
