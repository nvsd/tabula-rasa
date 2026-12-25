import test from 'node:test'
import assert from 'node:assert/strict'
import { pretendBroker } from '../dev/pretend-broker.js'
import { PERMISSION, addPerson } from '../src/people.js'
import { seal } from '../src/vault.js'
import { answer } from '../src/web.js'
import { makePipeline } from './setup.js'

const HOME = 'https://app.example'

test('the web side: signing in, the dashboard’s data and actions, and private pages', async (t) => {
  const broker = await pretendBroker()
  broker.site.people.push({ id: 3, name: 'Riley Sample', age: 40, city: 'Sacramento', state: 'CA' })
  const p = await makePipeline({ sites: [broker.script] })
  t.after(async () => { await p.close(); await broker.close() })
  await addPerson(p.ctx, { firstName: 'Riley', lastName: 'Sample', city: 'Sacramento', state: 'CA', email: 'riley@example.com' }, PERMISSION)
  await p.settle()
  let cookie = ''
  const ask = (path, { json, form, origin = HOME } = {}) => answer(new Request(HOME + path, {
    method: json || form ? 'POST' : 'GET', headers: { cookie, origin }, body: json ? JSON.stringify(json) : form ? new URLSearchParams(form) : undefined,
  }), p.ctx, () => new Response('the dashboard'))

  assert.match(await (await ask('/')).text(), /Sign in/)
  assert.equal((await ask('/sync/pull', { json: {} })).status, 401)
  assert.equal((await ask('/healthz')).status, 200)
  assert.equal((await ask('/login', { form: { password: 'wrong' } })).status, 401)
  const set = (await ask('/login', { form: { password: p.ctx.config.adminPassword } })).headers.get('set-cookie')
  assert.match(set, /HttpOnly; SameSite=Strict.*Secure/)
  const good = set.split(';')[0]
  cookie = `${good}0`
  assert.equal((await ask('/sync/pull', { json: {} })).status, 401)
  cookie = good
  assert.equal(await (await ask('/')).text(), 'the dashboard')
  assert.equal((await ask('/sync/pull', { json: {}, origin: 'https://evil.example' })).status, 403)

  const pull = async (from) => (await ask('/sync/pull', { json: { clientId: 'c1', cookie: from } })).json()
  const first = await pull(null)
  assert.ok(!JSON.stringify(first).includes('Riley'))
  assert.deepEqual((await pull(first.cookie)).patch, [])
  const stop = { json: { clientId: 'c1', mutations: [{ id: 1, name: 'stopSite', input: { id: 'pretend' } }, { id: 2, name: 'dropTables', input: {} }] } }
  assert.deepEqual((await (await ask('/sync/push', stop)).json()).results.map((r) => r.status), ['ok', 'rejected'])
  assert.equal((await (await ask('/sync/push', stop)).json()).lastMutationId, 2) // sent again after a lost answer
  assert.equal((await p.events('stopped')).length, 1)
  assert.equal((await pull(first.cookie)).lastMutationIds.c1, 2)

  const task = await p.task()
  assert.match(await (await ask(`/task/${task.id}`)).text(), /Riley Sample/)
  assert.match(await (await ask(`/task/${task.id}`, { form: { answer: 'pick', value: '7' } })).text(), /choose one of the listings/)
  assert.equal((await ask(`/task/${task.id}`, { form: { answer: 'pick', value: '1' } })).status, 303)
  assert.equal((await p.request('pretend')).status, 'ready')
  assert.match(await (await ask(`/capture/${(await p.db.one('SELECT id FROM captures')).id}`)).text(), /data:image\/jpeg/)
  await p.ctx.db.run("INSERT INTO obstacles (site, kind, about, reason, at) VALUES ('pretend', 'captcha', 'r1:1', '=1+1', 'now')")
  assert.match(await (await ask('/obstacles.csv')).text(), /"A check meant for people","'=1\+1","r1:1"/)

  // Someone doing a human check: say so, wait for the form, then get the link
  await p.db.run("UPDATE requests SET status = 'needs_person'")
  const { id: request } = await p.request('pretend')
  const check = await p.db.one("INSERT INTO tasks (request, site, kind, reason, created_at) VALUES (?, 'pretend', 'captcha', 'why', 'now') RETURNING id", request)
  assert.equal((await ask(`/task/${check.id}`, { form: { answer: 'ready' } })).headers.get('location'), `/help/${request}`)
  assert.match(await (await ask(`/help/${request}`)).text(), /Filling in the form/)
  await p.db.run('UPDATE requests SET sealed_live = ?', seal(p.ctx.config.masterKey, await p.db.one('SELECT * FROM people'), 'https://live.example/x'))
  assert.match(await (await ask(`/help/${request}`)).text(), /href="https:..live.example.x"/)
  const person = (await p.db.one('SELECT id FROM people')).id
  assert.match(await (await ask(`/people/${person}/forget`, { form: {} })).text(), /cannot be undone/)
  assert.ok(await p.db.one('SELECT 1 FROM people'))
  assert.equal((await ask(`/people/${person}/forget`, { form: { sure: 'yes' } })).status, 303)
  assert.equal(await p.db.one('SELECT 1 FROM people'), undefined)
})
