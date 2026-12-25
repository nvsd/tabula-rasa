// Serves the dashboard's data in the format Doomed's sync client speaks (protocol version 1).
import { askAbout, collectNow, decideBump, readAgain, setSending } from './bumps.js'
import { event } from './events.js'
import { fingerprint } from './evidence.js'
import { decide, makeLive, startSite, stopSite } from './scripts.js'
import { rows } from './view.js'

const number = (id) => Number(String(id).slice(1)) // the dashboard's ids start with a letter
const ACTIONS = {
  stopSite: (ctx, { id }) => stopSite(ctx, id, 'switched off by a person'),
  startSite: (ctx, { id }) => startSite(ctx, id),
  decideVersion: (ctx, { site, version, yes }) => decide(ctx, site, version, yes === true),
  useVersion: (ctx, { site, version }) => makeLive(ctx, site, version, 'chosen by a person'),
  checkNow: async (ctx, { id }) => {
    const n = await ctx.db.run("UPDATE requests SET next_at = ? WHERE id = ? AND status = 'watching'", ctx.now(), id)
    if (n) await event(ctx, 'info', 'check_asked', 'A person asked for a recheck now', { request: id })
  },
  rehearseNow: (ctx, { id }) => ctx.db.run('UPDATE sites SET probed_at = NULL, heal_at = NULL WHERE id = ?', id),
  setSending: (ctx, { on }) => setSending(ctx, on === true),
  collectNow,
  decideBump: (ctx, { id, state, wording }) => decideBump(ctx, number(id), state, wording),
  askAbout: (ctx, { id, question }) => askAbout(ctx, number(id), question),
  readAgain: (ctx, { id }) => readAgain(ctx, number(id)),
}
const lastFrom = async (db, client) => (await db.one('SELECT last_mutation FROM dashboard_clients WHERE id = ?', client))?.last_mutation ?? 0

export async function pull(ctx, { clientId, cookie }, origin) {
  const data = await rows(ctx, origin)
  const version = fingerprint(JSON.stringify(data)).slice(0, 24)
  const patch = version === cookie ? [] : [{ op: 'clear' }, ...Object.entries(data).flatMap(([collection, list]) => list.map((value) => ({ op: 'put', collection, value })))]
  return { cookie: version, lastMutationIds: { [clientId]: await lastFrom(ctx.db, clientId) }, patch }
}

export async function push(ctx, { clientId, mutations }) {
  let last = await lastFrom(ctx.db, clientId)
  const results = []
  for (const m of mutations) {
    // Every action can safely run twice, so it is only noted as done after it worked
    let result = { id: m.id, status: 'ok' }
    if (m.id > last) {
      try {
        if (!Object.hasOwn(ACTIONS, m.name)) throw new Error('unknown action')
        await ACTIONS[m.name](ctx, m.input)
      } catch (error) { result = { id: m.id, status: 'rejected', code: 'failed', error: error.message.slice(0, 200) } }
      last = m.id
      await ctx.db.run('INSERT INTO dashboard_clients (id, last_mutation) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET last_mutation = excluded.last_mutation', clientId, last)
    }
    results.push(result)
  }
  await ctx.wake?.() // so whatever was asked for starts now
  return { lastMutationId: last, results }
}

// Tells an open dashboard to pull again when anything has happened
export function stream(ctx, wait = (ms) => new Promise((done) => setTimeout(done, ms))) {
  const text = new TextEncoder()
  let open = true
  const body = new ReadableStream({
    async start(out) {
      const send = (type) => out.enqueue(text.encode(`event: ${type}\ndata: {}\n\n`))
      try {
        let seen = null
        for (let i = 0; open && i < 180; i++) { // about 15 minutes, then the dashboard connects again
          const { mark } = await ctx.db.one("SELECT (SELECT coalesce(max(id), 0) FROM events) || '-' || (SELECT coalesce(max(updated_at), '') FROM requests) || '-' || (SELECT coalesce(max(id), 0) FROM runs) || '-' || (SELECT coalesce(max(updated_at), '') FROM bumps) || '-' || (SELECT coalesce(max(id), 0) FROM bump_notes) AS mark")
          send(seen !== null && mark !== seen ? 'poke' : 'pong')
          seen = mark
          await wait(5000)
        }
        out.close()
      } catch { /* the dashboard was closed */ }
    },
    cancel() { open = false },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
}
