// The list of work. Every request and site says in its own row what should happen next, and plan() makes sure
// a job exists for it. Cloudflare's queue only wakes a worker up, so a lost message costs a minute, not a request.
import { event } from './events.js'
import { DAY, HOUR, later } from './time.js'
import { scrub } from './vault.js'

export const WORRYING = 5 // failures in a row before somebody is told
const LEASE = 15 * 60000 // the longest Cloudflare lets one job run
const backoff = (attempt) => Math.min(2 ** attempt * 60000, 6 * HOUR)

const READY = `j.state = 'queued' AND j.run_at <= ? AND (j.kind = 'study' OR s.stopped IS NULL
  AND (s.hold_until IS NULL OR s.hold_until <= ?)
  AND NOT (j.kind IN ('submit', 'open_link') AND NOT EXISTS (SELECT 1 FROM marks WHERE name = 'sending'))
  AND NOT (j.kind = 'submit' AND s.form_paused IS NOT NULL)
  AND NOT (j.kind IN ('find', 'check') AND s.search_paused IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM jobs r WHERE r.site = j.site AND r.state = 'running' AND r.kind <> 'study'))`

// One job at a time per site: polite to the broker, and a bad script fails once instead of fifty times at once
export const claim = (db, now) => db.one(`
  UPDATE jobs SET state = 'running', attempts = attempts + 1, lease_until = ?
  WHERE id = (SELECT j.id FROM jobs j JOIN sites s ON s.id = j.site WHERE ${READY} ORDER BY j.run_at, j.id LIMIT 1)
  RETURNING *`, later(now, LEASE), now, now)

export const waiting = async (db, now) => (await db.one(`SELECT count(DISTINCT j.site) AS n FROM jobs j JOIN sites s ON s.id = j.site WHERE ${READY}`, now, now)).n

export const finish = (db, job, now) => db.run("UPDATE jobs SET state = 'done', finished_at = ?, error = NULL WHERE id = ? AND attempts = ? AND state = 'running'", now, job.id, job.attempts)

// A failed job is always tried again, less often each time. Returns true when it is time to tell somebody.
export async function fail(db, job, now, error) {
  await db.run("UPDATE jobs SET state = 'queued', run_at = ?, error = ?, lease_until = NULL WHERE id = ? AND attempts = ? AND state = 'running'",
    later(now, backoff(job.attempts)), scrub(error), job.id, job.attempts)
  return job.attempts === WORRYING
}

export const lost = (db, now) => db.all("SELECT * FROM jobs WHERE state = 'running' AND lease_until < ?", now)

export async function plan(ctx) {
  const now = ctx.now()
  const add = (kind, from, ...values) => [`INSERT INTO jobs (kind, subject, site, run_at, created_at) SELECT '${kind}', ${from} ON CONFLICT DO NOTHING`, now, now, ...values]
  await ctx.db.batch([
    ["UPDATE requests SET status = 'finding', updated_at = ? WHERE status = 'not_listed' AND next_at <= ?", now, now],
    add('find', "id, site, ?, ? FROM requests WHERE status = 'finding' AND person IS NOT NULL"),
    add('submit', "id, site, ?, ? FROM requests WHERE status = 'ready' AND person IS NOT NULL"),
    add('open_link', "id, site, ?, ? FROM requests WHERE status = 'waiting_email' AND sealed_confirm IS NOT NULL AND person IS NOT NULL"),
    add('check', "id, site, ?, ? FROM requests WHERE status = 'watching' AND next_at <= ? AND person IS NOT NULL", now),
    add('heal', 'id, id, ?, ? FROM sites WHERE stopped IS NULL AND (form_paused IS NOT NULL OR search_paused IS NOT NULL) AND (heal_at IS NULL OR heal_at <= ?)', now),
    add('probe', 'id, id, ?, ? FROM sites WHERE stopped IS NULL AND form_paused IS NULL AND search_paused IS NULL AND (probed_at IS NULL OR probed_at <= ?)', later(now, -DAY)),
    // Reading happens when something new was collected, or when the last word is a person's question
    add('study', `id, site, ?, ? FROM bumps WHERE ? AND mark IS NOT NULL AND (advised_mark IS NOT mark
      OR 'you' = (SELECT who FROM bump_notes WHERE bump = bumps.id ORDER BY id DESC LIMIT 1))`, ctx.model ? 1 : 0),
  ])
}

export async function keepsFailing(ctx, job, error) {
  await event(ctx, 'alert', 'job_failed', `The ${job.kind} job failed ${job.attempts} times and will be tried again: ${scrub(error)}`, { site: job.site, request: ['heal', 'probe', 'study'].includes(job.kind) ? null : job.subject })
}
