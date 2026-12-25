// The Cloudflare side: a schedule every minute, a queue that does the browser work, incoming email and the web pages.
import { pick } from './agents.js'
import { loadConfig } from './config.js'
import { receive } from './mail.js'
import { plan, waiting } from './queue.js'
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
    model: pick('repair', config.repairAgent)({ config, db, now, ai: env.AI }),
    captchaAgent: pick('captcha', config.captchaAgent),
    sendEmail: env.EMAIL && ((message) => env.EMAIL.send(message)),
    files: { put: (name, text) => env.FILES.put(name, text), get: async (name) => (await env.FILES.get(name))?.text(), delete: (name) => env.FILES.delete(name) },
    browser: pick('browser', config.browserAgent)(env),
  }
}

// One message is one worker's worth of work. The list of jobs is in the database, so messages carry nothing.
async function wake(ctx, env, most = 100) { // the most messages one batch can hold
  const n = Math.min(await waiting(ctx.db, ctx.now()), most)
  if (n) await env.WORK.sendBatch(Array.from({ length: n }, () => ({ body: 'work' })))
}

export default {
  async scheduled(_, env) {
    const ctx = context(env)
    await tick(ctx)
    await wake(ctx, env)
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
    const ctx = context(env)
    ctx.wake = async () => { await plan(ctx); await wake(ctx, env, 1) }
    return answer(request, ctx, (r) => env.ASSETS.fetch(r))
  },
}
