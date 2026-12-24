import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { pretendBroker } from '../dev/pretend-broker.js'
import { askAbout, decideBump, noteTerms, setSending } from '../src/bumps.js'
import { PERMISSION, addPerson } from '../src/people.js'
import { savedPage } from '../src/pages.js'
import { rows } from '../src/view.js'
import { makePipeline } from './setup.js'

const RILEY = { firstName: 'Riley', lastName: 'Sample', city: 'Sacramento', state: 'CA', email: 'riley@example.com' }
const open = []
afterEach(async () => { for (const x of open.splice(0)) await x.close() })

async function start({ change, script, ...rest }) {
  const broker = await pretendBroker()
  Object.assign(broker.site, change)
  const p = await makePipeline({ sites: [{ ...broker.script, ...script }], ...rest })
  open.push(p, broker)
  return { p, site: broker.site }
}
const bumps = (p) => p.db.all('SELECT * FROM bumps ORDER BY kind')

test('while collecting, every bump is recorded and nothing is sent until a person starts it', async () => {
  const { p, site } = await start({ change: { form: 'captcha' }, script: { after: 'email_link' }, sending: false })
  await addPerson(p.ctx, RILEY, PERMISSION)
  await p.settle()
  assert.equal(site.sent.length, 0)
  assert.equal((await p.request('pretend')).status, 'ready')
  assert.deepEqual((await bumps(p)).map((b) => b.kind), ['captcha', 'email_step'])
  const [captcha] = await bumps(p)
  assert.ok(captcha.page && captcha.capture)
  assert.doesNotMatch(JSON.stringify([...p.files.entries()].filter(([k]) => k.startsWith('bumps/'))), /Riley/)
  site.form = 'plain'
  await setSending(p.ctx, true)
  await p.settle()
  assert.equal(site.sent.length, 1)
})

test('terms are saved with their documents, read by the model, and can be asked about', async () => {
  const asked = []
  const model = {
    advise: async (facts) => { asked.push(facts); return { summary: 'Disputes go to an arbitrator', points: [{ point: 'No court', quote: 'settled by binding arbitration' }, { point: 'Made up', quote: 'you owe us money' }], suggestion: 'Refuse', why: 'Because' } },
    answer: async ({ notes }) => ({ answer: `About: ${notes.at(-1).text}`, quotes: ['Any dispute is settled', 'not in there'] }),
  }
  const { p, site } = await start({ change: { form: 'terms' }, sending: false, model })
  await p.settle()
  const [bump] = await bumps(p)
  assert.equal(asked.length, 1)
  assert.match(asked[0].wording[0], /binding arbitration/)
  assert.match(asked[0].us, /No removal request has been sent/)
  assert.match(asked[0].documents[0].text, /Any dispute is settled/)
  assert.match(await (await savedPage(p.ctx, bump.id, '0')).text(), /Any dispute/)
  let data = await rows(p.ctx, 'https://app.example')
  assert.deepEqual(data.points.map((x) => x.quote), ['settled by binding arbitration', '']) // invented quotes are dropped

  await askAbout(p.ctx, bump.id, 'Can they sue?')
  await askAbout(p.ctx, bump.id, 'Can they sue?') // sent twice by the browser
  await p.settle()
  data = await rows(p.ctx, 'https://app.example')
  assert.deepEqual(data.notes.map((n) => n.text), ['Can they sue?', 'About: Can they sue?\n\n“Any dispute is settled”'])
  assert.equal(asked.length, 1)

  // A changed document is reported and read again. The decision stands, because the form says the same.
  await decideBump(p.ctx, bump.id, 'accepted', bump.wording_mark)
  site.moreTerms = 'You also pay a fee.'
  await p.pass(8)
  assert.equal((await p.events('document_changed')).length, 1)
  assert.equal(asked.length, 2)
  assert.equal((await bumps(p))[0].state, 'accepted')
})

test('refused terms stop the form, and the request goes by email where that is on', async () => {
  const mails = []
  const { p, site } = await start({ change: { form: 'terms' }, script: { email: 'privacy@broker.example' }, config: { mailDomain: 'mail.example', sendEmail: true }, sendEmail: async (m) => { mails.push(m) } })
  await p.settle()
  const [bump] = await bumps(p)
  await decideBump(p.ctx, bump.id, 'refused')
  await addPerson(p.ctx, RILEY, PERMISSION)
  await p.settle()
  assert.equal(site.sent.length, 0)
  assert.equal(mails.length, 1)
  assert.equal(await noteTerms(p.ctx, 'pretend', JSON.parse(bump.wording)), 'refused')
})

test('reading does not wait for the site, and a blocked site is still collected', async () => {
  const model = { advise: async () => ({ summary: 'It blocks us', points: [], suggestion: 'Write to them', why: '' }) }
  const { p } = await start({ change: { blocked: true }, sending: false, model })
  await p.settle()
  const [bump] = await bumps(p)
  assert.equal(bump.kind, 'blocked')
  assert.equal(JSON.parse(bump.advice).summary, 'It blocks us')
  assert.match(JSON.parse(bump.page).title, /Just a moment/)
  assert.ok((await p.db.one('SELECT hold_until FROM sites')).hold_until)
})
