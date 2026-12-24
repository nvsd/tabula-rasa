// The Cloudflare side: a schedule every minute, a queue that does the browser work, incoming email and the web pages.
import { launch } from '@cloudflare/playwright'
import { loadConfig } from './config.js'
import { receive } from './mail.js'
import { makeModel } from './model.js'
import { waiting } from './queue.js'
import { tick, work } from './tick.js'
import { answer } from './web.js'

const d1 = (binding) => {
  const ask = (sql, values) => binding.prepare(sql).bind(...values)
  return {
    all: async (sql, ...values) => (await ask(sql, values).all()).results,
    one: async (sql, ...values) => (await ask(sql, values).all()).results[0],
    run: async (sql, ...values) => (await ask(sql, values).run()).meta.changes,
    batch: (list) => binding.batch(list.map(([sql, ...values]) => ask(sql, values))),
  }
}

function context(env) {
  const config = loadConfig(env)
  const db = d1(env.DB)
  const now = () => new Date().toISOString()
  return {
    config, db, now,
    sites: env.DEMO_SITES ? JSON.parse(env.DEMO_SITES) : undefined, // only the demo sets this
    model: makeModel({ config, db, now }),
    files: { put: (name, text) => env.FILES.put(name, text), get: async (name) => (await env.FILES.get(name))?.text(), delete: (name) => env.FILES.delete(name) },
    // To use another browser provider, return its Playwright browser here. Session recording stays off: recordings
    // keep everything typed into a form.
    browser: { open: () => launch(env.BROWSER) },
  }
}

// One message is one worker's worth of work. The list of jobs is in the database, so messages carry nothing.
async function wake(ctx, env, most) {
  const n = Math.min(await waiting(ctx.db, ctx.now()), most)
  if (n) await env.WORK.sendBatch(Array.from({ length: n }, () => ({ body: 'work' })))
}

export default {
  async scheduled(_, env) {
    const ctx = context(env)
    await tick(ctx)
    await wake(ctx, env, ctx.config.browsers)
  },
  async queue(batch, env) {
    const ctx = context(env)
    if (await work(ctx)) await wake(ctx, env, 1)
    batch.ackAll()
  },
  async email(message, env) {
    const known = await receive(context(env), message.to, message.raw)
    if (!known) message.setReject('No such address')
  },
  async fetch(request, env) {
    return answer(request, context(env), (r) => env.ASSETS.fetch(r))
  },
}
