// Which version of each site's script is in use, and how a new one earns its place.
import { SITES } from '../engine/sites.js'
import { problems } from '../engine/check.js'
import { event } from './events.js'
import { noteObstacle } from './obstacles.js'
import { HOUR, later } from './time.js'

export const TRIAL_WINS = 3
const read = (row) => row && { ...row, body: JSON.parse(row.body), changes: JSON.parse(row.changes) }
const WORKING = 'form_paused = NULL, search_paused = NULL, heal_tries = 0, heal_at = NULL'

// Puts in scripts that are new or were edited by hand. Compared by the file's own version number,
// so a deploy does not undo repairs made since.
export async function seedSites(ctx) {
  const sites = ctx.sites ?? SITES
  const known = new Map((await ctx.db.all("SELECT site, max(json_extract(body, '$.version')) AS version FROM scripts WHERE origin = 'written by hand' GROUP BY site")).map((r) => [r.site, r.version]))
  for (const s of sites.filter((x) => !(known.get(x.id) >= x.version))) {
    const bad = problems(s)
    if (bad.length) throw new Error(bad.join('; '))
    await ctx.db.batch([
      ['INSERT INTO sites (id, name) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name', s.id, s.name],
      ["UPDATE scripts SET status = 'old' WHERE site = ? AND status IN ('live', 'trial')", s.id],
      insert(s, { status: 'live', origin: 'written by hand', now: ctx.now() }),
      [`UPDATE sites SET ${WORKING} WHERE id = ?`, s.id],
    ])
  }
}

const insert = (body, { status, origin, changes = [], part = 'form', now }) => [
  `INSERT INTO scripts (site, version, body, status, origin, changes, part, created_at)
   SELECT ?, coalesce(max(version), 0) + 1, ?, ?, ?, ?, ?, ? FROM scripts WHERE site = ?`,
  body.id, JSON.stringify(body), status, origin, JSON.stringify(changes), part, now, body.id]

export const current = async (db, site) => read(await db.one("SELECT * FROM scripts WHERE site = ? AND status IN ('trial', 'live') ORDER BY status = 'trial' DESC LIMIT 1", site))
export const older = async (db, site) => (await db.all("SELECT * FROM scripts WHERE site = ? AND status = 'old' ORDER BY version DESC LIMIT 3", site)).map(read)

// A trial takes over at once, because the live version is already failing. Jobs run one at a time per
// site, so a bad trial is stopped by its first failure.
export async function startTrial(ctx, body, { origin, changes = [], part = 'form' }) {
  await ctx.db.batch([
    ["UPDATE scripts SET status = 'rejected' WHERE site = ? AND status = 'trial'", body.id],
    insert(body, { status: 'trial', origin, changes, part, now: ctx.now() }),
  ])
  const { version } = await current(ctx.db, body.id)
  await event(ctx, 'info', 'trial_started', `Version ${version} is on trial (${origin})`, { site: body.id, version, changes })
}

export async function propose(ctx, body, { origin, why }) {
  if (await ctx.db.one("SELECT 1 FROM scripts WHERE site = ? AND status = 'proposed'", body.id)) return
  await ctx.db.run(...insert(body, { status: 'proposed', origin, now: ctx.now() }))
  await event(ctx, 'alert', 'approval_needed', `A new script is ready, but ${why}. Approve or reject it on the site's page`, { site: body.id })
}

// A person's yes or no to a proposed script. A yes still starts as a trial.
export async function decide(ctx, site, version, yes) {
  const row = await ctx.db.one("SELECT body FROM scripts WHERE site = ? AND version = ? AND status = 'proposed'", site, version)
  if (!row) return
  await ctx.db.batch([
    ["UPDATE scripts SET status = 'rejected' WHERE site = ? AND (status = 'trial' OR version = ?)", site, version],
    ...(yes ? [["UPDATE scripts SET status = 'trial' WHERE site = ? AND version = ?", site, version], [`UPDATE sites SET ${WORKING} WHERE id = ?`, site]] : []),
  ])
  await event(ctx, 'info', yes ? 'approved' : 'rejected', `Version ${version} was ${yes ? 'approved and is on trial' : 'rejected'}`, { site, version })
}

export async function makeLive(ctx, site, version, why) {
  if (!await ctx.db.one("SELECT 1 FROM scripts WHERE site = ? AND version = ? AND status <> 'proposed'", site, version)) return
  await ctx.db.batch([
    ["UPDATE scripts SET status = 'old' WHERE site = ? AND status IN ('live', 'trial')", site],
    ["UPDATE scripts SET status = 'live' WHERE site = ? AND version = ?", site, version],
    [`UPDATE sites SET ${WORKING} WHERE id = ?`, site],
  ])
  await event(ctx, 'info', 'version_live', `Version ${version} is live: ${why}`, { site, version })
}

export async function won(ctx, script, part) {
  if (script.status !== 'trial' || script.part !== part) return
  const row = await ctx.db.one("UPDATE scripts SET wins = wins + 1 WHERE site = ? AND version = ? AND status = 'trial' RETURNING wins", script.site, script.version)
  if (row?.wins >= TRIAL_WINS) await makeLive(ctx, script.site, script.version, `${TRIAL_WINS} real runs worked`)
}

export async function lostTrial(ctx, script, reason) {
  if (script.status !== 'trial') return
  const n = await ctx.db.run("UPDATE scripts SET status = 'rejected' WHERE site = ? AND version = ? AND status = 'trial'", script.site, script.version)
  if (n) await event(ctx, 'warn', 'rolled_back', `Version ${script.version} failed on trial and was rolled back: ${reason}`, { site: script.site, version: script.version })
}

export const recordRun = (ctx, script, { part, rehearsal = false, status, reason = null, ms = null }) =>
  ctx.db.run('INSERT INTO runs (site, version, part, rehearsal, status, reason, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    script.site, script.version, part, rehearsal ? 1 : 0, status, reason, ms, ctx.now())

// A failure stops that part of the site for everyone straight away. The repair job then decides whether it was a hiccup.
export async function pause(ctx, script, part, reason) {
  await lostTrial(ctx, script, reason)
  const n = await ctx.db.run(`UPDATE sites SET ${part}_paused = ? WHERE id = ? AND ${part}_paused IS NULL`, reason, script.site)
  if (n) await event(ctx, 'warn', 'paused', `Paused the ${part}: ${reason}`, { site: script.site, version: script.version })
}

// For things a repair must not decide alone. Only a person starts the site again.
export async function stopSite(ctx, site, reason) {
  const n = await ctx.db.run('UPDATE sites SET stopped = ? WHERE id = ? AND stopped IS NULL', reason, site)
  if (n) await event(ctx, 'alert', 'stopped', `Stopped until you start it again: ${reason}`, { site })
}

export async function startSite(ctx, site) {
  // Starting again accepts the terms wording now on the form, so the next run records it afresh
  const n = await ctx.db.run('UPDATE sites SET stopped = NULL, terms = NULL, blocks = 0, hold_until = NULL, heal_tries = 0, heal_at = NULL WHERE id = ?', site)
  if (n) await event(ctx, 'info', 'started', 'Started again by a person', { site })
}

// New wording in an agreement can cost a customer their rights, so it is never waved through
export async function sameTerms(ctx, script, terms) {
  const seen = JSON.stringify(terms.map((t) => t.text).sort())
  const { terms: known } = await ctx.db.one('SELECT terms FROM sites WHERE id = ?', script.site)
  if (known === seen) return true
  if (known === null) return Boolean(await ctx.db.run('UPDATE sites SET terms = ? WHERE id = ?', seen, script.site))
  await stopSite(ctx, script.site, 'the agreement wording on the form changed')
  return false
}

const HOLDS = [1, 6, 24, 72, 168]
export async function hold(ctx, site, reason) {
  const { blocks } = await ctx.db.one('UPDATE sites SET blocks = blocks + 1 WHERE id = ? RETURNING blocks', site)
  await noteObstacle(ctx, site, 'blocked', ctx.now().slice(0, 10), reason)
  const hours = HOLDS[Math.min(blocks, HOLDS.length) - 1]
  await ctx.db.run('UPDATE sites SET hold_until = ? WHERE id = ?', later(ctx.now(), hours * HOUR), site)
  await event(ctx, blocks === 3 ? 'alert' : 'warn', 'blocked', `The site blocked us (${reason}). Waiting ${hours} hours before trying again`, { site, blocks })
  return blocks
}
export const unblocked = (ctx, site) => ctx.db.run('UPDATE sites SET blocks = 0, hold_until = NULL WHERE id = ? AND blocks > 0', site)
