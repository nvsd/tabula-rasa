import test from 'node:test'
import assert from 'node:assert/strict'
import { EVENTS, FINAL, RULES, addDays, newRequest, senders, sourcesFor, step } from '../engine/laws.js'
import { brokerCounts, nextCheck, takedownStatus } from '../engine/takedown.js'
import { rateScript, shouldPause } from '../engine/ratings.js'
import { addEvidence, broken, head } from '../src/evidence.js'
import { openDb } from './setup.js'

const all = Object.entries(RULES.states).flatMap(([state, s]) => Object.keys(s.requests).map((kind) => ({ state, kind })))
const days = (n) => new Date(Date.UTC(2026, 8, 1) + n * 86400000).toISOString()

test('every reachable situation in every state has a way to finish, and nothing is sent without permission', () => {
  let seen = 0
  for (const which of all) {
    const start = newRequest({ id: '1', site: 'x', ...which })
    const key = (r) => JSON.stringify([r.status, r.permission, r.sentBy, r.due, r.extended, r.appealed])
    const graph = new Map(), found = new Map([[key(start), start]])
    for (const [k, r] of found) {
      const nexts = new Set()
      // Any event, not just the allowed ones, right away or long after
      for (const type of new Set(Object.values(EVENTS).flat())) for (const gap of [0, 200]) for (const by of ['us', 'customer']) for (const permission of [null, 'signed-1']) {
        const on = addDays('2026-09-01', r.history.length ? Math.round((new Date(r.history.at(-1).on) - new Date('2026-09-01')) / 86400000) + gap : 0)
        let n
        try { n = step(r, { type, on, by, permission }) } catch { continue }
        if (n.sentBy) assert.ok(n.permission, 'sent without permission')
        if (n.sentBy) assert.ok(senders(n).includes(n.sentBy))
        if (key(n) !== k) nexts.add(key(n))
        if (!found.has(key(n)) && n.history.length < 8) found.set(key(n), n)
      }
      graph.set(k, nexts)
    }
    const canFinish = (k, been = new Set()) => FINAL.includes(JSON.parse(k)[0]) || (!been.has(k) && (been.add(k), [...(graph.get(k) ?? [])].some((n) => canFinish(n, been))))
    for (const k of graph.keys()) assert.ok(canFinish(k), k)
    seen += graph.size
  }
  assert.ok(seen > 100, String(seen))
})

test('an agent cannot send a deletion request in Texas or Colorado', () => {
  for (const state of ['TX', 'CO']) {
    const r = step(newRequest({ id: '1', site: 'x', state, kind: 'delete' }), { type: 'permit', on: '2026-09-01', permission: 'p' })
    assert.throws(() => step(r, { type: 'send', on: '2026-09-01', by: 'us' }), /customer has to send/)
    assert.equal(step(r, { type: 'send', on: '2026-09-01', by: 'customer' }).status, 'waiting')
  }
})

const sent = (state, kind, on = '2026-09-01') => step(step(newRequest({ id: '1', site: 'x', state, kind }), { type: 'permit', on, permission: 'p' }), { type: 'send', on, by: 'customer' })

test('deadlines match the rules', () => {
  assert.equal(sent('CA', 'opt_out').due, '2026-09-22') // 15 business days from a Tuesday
  assert.equal(sent('CA', 'delete').due, '2026-10-16')
  assert.equal(sent('TX', 'opt_out').due, '2026-10-16')
  assert.equal(sent('FL', 'delete').due, null)
  assert.equal(step(sent('TX', 'opt_out'), { type: 'extend', on: '2026-10-01' }).due, '2026-11-30')
  assert.throws(() => step(sent('CA', 'opt_out'), { type: 'extend', on: '2026-09-02' }))
  assert.throws(() => sent('CA', 'platform_delete', '2026-07-31'), /not available/)
})

test('overdue only after the grace days', () => {
  const r = sent('TX', 'opt_out')
  assert.equal(step(r, { type: 'check', on: '2026-10-21' }).status, 'waiting')
  assert.equal(step(r, { type: 'check', on: '2026-10-22' }).status, 'overdue')
})

test('every rule has a source, a link and a date', () => {
  for (const which of all) {
    const list = sourcesFor(newRequest({ id: '1', site: 'x', ...which }))
    assert.ok(list.length)
    for (const s of list) assert.ok(s?.cite && s.url.startsWith('https://') && s.checked && s.current && s.lawyerReviewed === false)
  }
})

test('a listing is only called gone after 45 days and a working control search', () => {
  const at = (n, listing, control = 'found') => ({ at: days(n), listing, control })
  const status = (...checks) => takedownStatus({ submittedAt: days(0), checks })
  assert.equal(takedownStatus({}), 'not_submitted')
  assert.equal(status(), 'submitted')
  assert.equal(status(at(3, 'not_found')), 'gone_so_far')
  assert.equal(status(at(46, 'not_found')), 'verified_gone')
  assert.equal(status(at(46, 'not_found', 'not_found')), 'cannot_verify')
  assert.equal(status(at(46, 'error')), 'cannot_verify')
  assert.equal(status(at(46, 'found')), 'still_public')
  assert.equal(status(at(46, 'not_found'), at(136, 'found')), 'came_back')
  assert.equal(takedownStatus({ submittedAt: days(0), checks: [at(3, 'not_found')], now: days(70) }), 'check_overdue')
  assert.equal(nextCheck({ submittedAt: days(0), checks: [at(3, 'found')] }), days(14))
})

test('ratings wait for enough runs and pause a failing script', () => {
  const run = (status, n) => ({ status, at: days(n) })
  assert.equal(rateScript([run('ready', 1)]).form.rating, 'not enough data')
  const good = Array.from({ length: 20 }, (_, i) => run('ready', i))
  assert.deepEqual(rateScript([...good, run('blocked', 30)]), { form: { good: 20, total: 20, rating: 100, atLeast: 84 }, removal: { good: 0, total: 0, rating: 'not enough data' }, blocked: 1 })
  assert.equal(shouldPause([...good, run('broken', 21)]), null)
  assert.equal(shouldPause([...good, run('broken', 21), run('broken', 22)]), 'failed twice in a row')
})

test('evidence cannot be changed quietly, and broker counts hold no customer details', async () => {
  const db = openDb()
  await addEvidence(db, { request: 'r1:1', site: 'a', at: days(0), kind: 'submitted' })
  // Two jobs writing at the same moment both end up in the chain
  await Promise.all([46, 47].map((n) => addEvidence(db, { request: 'r1:1', site: 'a', at: days(n), kind: 'check', listing: 'found', control: 'found', file: Buffer.from('picture') })))
  const last = await head(db)
  assert.equal(await broken(db, last), null)
  assert.throws(() => db.raw.exec("UPDATE evidence SET listing = 'not_found'"), /cannot be changed/)
  assert.throws(() => db.raw.exec('DELETE FROM evidence'), /cannot be deleted/)
  const checks = await db.all("SELECT at, listing, control FROM evidence WHERE kind = 'check'")
  const [count] = brokerCounts([{ id: 'r1', site: 'a', submittedAt: days(0), checks }], days(50))
  assert.equal(count.stillPublicAfter45Days, 1)
  assert.ok(!JSON.stringify(count).includes('r1'))
  db.raw.exec('DROP TRIGGER evidence_no_update; DROP TRIGGER evidence_no_delete')
  db.raw.exec('DELETE FROM evidence WHERE id = 3')
  assert.match(await broken(db, last), /does not match/)
  db.raw.exec("UPDATE evidence SET at = '2020-01-01'")
  assert.match(await broken(db), /was changed/)
})
