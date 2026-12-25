// The pipeline with a throwaway database, a clock the test moves and a real browser
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { openBrowser } from '../dev/browser.js'
import { person } from '../src/agents/person.js'
import { setSending } from '../src/bumps.js'
import { tick, work } from '../src/tick.js'
import { seedSites } from '../src/scripts.js'
import { later } from '../src/time.js'

// Same four calls as D1
export function openDb(file = ':memory:') {
  const raw = new DatabaseSync(file)
  raw.exec(readFileSync(new URL('../migrations/0001_start.sql', import.meta.url), 'utf8'))
  const db = {
    raw,
    all: async (sql, ...values) => raw.prepare(sql).all(...values).map((r) => ({ ...r })),
    one: async (sql, ...values) => { const [r] = raw.prepare(sql).all(...values); return r && { ...r } },
    run: async (sql, ...values) => Number(raw.prepare(sql).run(...values).changes),
    async batch(list) {
      raw.exec('BEGIN')
      try { for (const [sql, ...values] of list) raw.prepare(sql).run(...values); raw.exec('COMMIT') } catch (error) { raw.exec('ROLLBACK'); throw error }
    },
  }
  return db
}

export async function makePipeline({ sites, model = null, sendEmail = null, config = {}, start = '2026-09-01T12:00:00.000Z', sending = true }) {
  const browser = await openBrowser()
  const files = new Map()
  let clock = start
  const ctx = {
    db: openDb(), model, sendEmail, captchaAgent: person, now: () => clock,
    config: { masterKey: Buffer.alloc(32, 7), adminPassword: 'a long test password', settle: 60, quiet: true, mailDomain: null, alertWebhook: null, ...config },
    files: { put: async (k, v) => { files.set(k, v) }, get: async (k) => files.get(k), delete: async (k) => { files.delete(k) }, all: files },
    // Each job gets its own profile, and closing it leaves the shared browser running
    browser: { open: async () => { const open = []; return { newContext: async (o) => { const c = await browser.newContext(o); open.push(c); return c }, close: () => Promise.all(open.map((c) => c.close())) } } },
  }
  ctx.sites = sites
  await seedSites(ctx)
  if (sending) await setSending(ctx, true)
  return {
    ctx, db: ctx.db, files,
    // Runs the schedule and everything that is due, then stops
    async settle() { await tick(ctx); for (let i = 0; await work(ctx); i++) if (i > 60) throw new Error('the pipeline never settles') },
    async pass(days) { clock = later(clock, days * 86400000); await this.settle() },
    request: (site) => ctx.db.one('SELECT * FROM requests WHERE site = ?', site),
    events: async (kind) => (await ctx.db.all('SELECT * FROM events WHERE kind = ? ORDER BY id', kind)),
    task: () => ctx.db.one('SELECT * FROM tasks WHERE done_at IS NULL'),
    close: () => browser.close(),
  }
}
