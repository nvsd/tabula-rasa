// Runs once a minute. Each part runs even when another fails.
import { event, sendAlerts } from './events.js'
import { head } from './evidence.js'
import { heal, probe } from './heal.js'
import { enrolEveryone } from './people.js'
import * as queue from './queue.js'
import { seedSites } from './scripts.js'
import { check, deadlines, find, load, openLink, recover, submit } from './stages.js'
import { lateEmails, needPerson } from './tasks.js'
import { DAY, later } from './time.js'

const JOBS = { find, submit, open_link: openLink, check, probe, heal }
const mark = (ctx, name) => ctx.db.run('INSERT INTO marks (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value', name, ctx.now())

export async function tick(ctx) {
  const parts = { seedSites, enrolEveryone, lostJobs, recover, deadlines, lateEmails, tidy, plan: queue.plan, sendAlerts }
  for (const [name, part] of Object.entries(parts)) {
    try { await part(ctx) } catch (error) {
      console.error(JSON.stringify({ level: 'alert', kind: 'tick_failed', part: name, text: error.message }))
      if (name !== 'sendAlerts') await event(ctx, 'alert', 'tick_failed', `The ${name} step of the schedule failed: ${error.message.slice(0, 200)}`).catch(() => {})
    }
  }
  await mark(ctx, 'tick')
}

async function lostJobs(ctx) {
  for (const job of await queue.lost(ctx.db, ctx.now())) await failed(ctx, job, new Error('the worker stopped in the middle'))
}

async function failed(ctx, job, error) {
  if (!await queue.fail(ctx.db, job, ctx.now(), error)) return
  await queue.jobDied(ctx, job, error)
  if (job.kind === 'probe' || job.kind === 'heal') return
  const it = await load(ctx, job.subject, 'finding', 'ready', 'waiting_email', 'watching')
  if (it) await needPerson(ctx, it.r, 'job_failed', `The ${job.kind} step failed ${job.attempts} times`)
}

// Does one job. Returns false when there was nothing to do.
export async function work(ctx) {
  const job = await queue.claim(ctx.db, ctx.now())
  if (!job) return false
  try {
    await JOBS[job.kind](ctx, job.subject)
    await queue.finish(ctx.db, job, ctx.now())
  } catch (error) { await failed(ctx, job, error) }
  await recover(ctx)
  await queue.plan(ctx) // whatever the job led to can start now instead of at the next minute
  return true
}

// Once a day: note the fingerprint of all evidence so far in the logs, and drop what is no longer useful
async function tidy(ctx) {
  const last = await ctx.db.one("SELECT value FROM marks WHERE name = 'tidy'")
  const now = ctx.now()
  if (last && last.value > later(now, -DAY)) return
  await event(ctx, 'info', 'evidence_head', `Evidence so far ends with ${await head(ctx.db)}`)
  for (const { id, file } of await ctx.db.all('SELECT id, file FROM captures WHERE person IS NULL AND at < ? LIMIT 200', later(now, -14 * DAY))) {
    await ctx.files.delete(file)
    await ctx.db.run('DELETE FROM captures WHERE id = ?', id)
  }
  await ctx.db.batch([
    ["DELETE FROM jobs WHERE state IN ('done', 'dead') AND finished_at < ?", later(now, -30 * DAY)],
    ['DELETE FROM events WHERE at < ?', later(now, -365 * DAY)],
  ])
  await mark(ctx, 'tidy')
}
