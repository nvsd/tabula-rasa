// What the dashboard shows. Built fresh for each change, and never holds a personal detail: people appear
// as a short code, and anything private is opened on its own page (src/pages.js).
import { BUMPS, isSending } from './bumps.js'
import { rateScript } from '../engine/ratings.js'
import { DAY, HOUR, later } from './time.js'
import { WORRYING } from './queue.js'
import { OBSTACLES } from './obstacles.js'
import { TASKS } from './tasks.js'

const PRICE = { input: 4 / 1e6, output: 20 / 1e6 } // dollars per token for claude-opus-5-6
export const STATUS = {
  finding: 'Looking for the listing', not_listed: 'Not listed', ready: 'Ready to send', submitting: 'Sending', waiting_email: 'Waiting for the site’s email',
  watching: 'Sent, rechecking', needs_person: 'Could not finish', stopped: 'Stopped',
}
export const PROOF = {
  not_submitted: 'Not sent', submitted: 'Sent, no answer yet', gone_so_far: 'Gone so far', verified_gone: 'Proven gone', still_public: 'Still public',
  came_back: 'Came back', cannot_verify: 'Cannot be proven', check_overdue: 'Recheck is late',
  ...Object.fromEntries(Object.entries(TASKS).filter(([, t]) => !t.question).map(([k, t]) => [k, t.title])),
}

export async function health(ctx) {
  const now = ctx.now()
  const [tick, stuck, failing, unsent] = await Promise.all([
    ctx.db.one("SELECT value FROM marks WHERE name = 'tick'"),
    ctx.db.one("SELECT count(*) AS n FROM jobs j JOIN sites s ON s.id = j.site WHERE j.state = 'queued' AND j.run_at < ? AND s.stopped IS NULL AND s.hold_until IS NULL AND s.form_paused IS NULL AND s.search_paused IS NULL AND (j.kind NOT IN ('submit', 'open_link') OR EXISTS (SELECT 1 FROM marks WHERE name = 'sending'))", later(now, -6 * HOUR)),
    ctx.db.one("SELECT count(*) AS n FROM jobs WHERE state <> 'done' AND attempts >= ?", WORRYING),
    ctx.db.one("SELECT count(*) AS n FROM events WHERE level = 'alert' AND notified_at IS NULL AND at < ?", later(now, -HOUR)),
  ])
  const problems = []
  if (!tick || tick.value < later(now, -5 * 60000)) problems.push('the schedule has not run for 5 minutes')
  if (stuck.n) problems.push(`${stuck.n} jobs have waited more than 6 hours`)
  if (failing.n) problems.push(`${failing.n} jobs keep failing`)
  if (ctx.config.alertWebhook && unsent.n) problems.push(`${unsent.n} alerts could not be delivered`)
  return { ok: !problems.length, problems, lastTick: tick?.value ?? null }
}

export async function rows(ctx, origin) {
  const { db } = ctx
  const now = ctx.now()
  const [sites, scripts, runs, requests, counts, events, tasks, captures, evidence, obstacles, calls, ok, bumps, notes, sending] = await Promise.all([
    db.all('SELECT * FROM sites ORDER BY name'),
    db.all("SELECT site, version, status, origin, changes, wins, part, created_at, json_extract(body, '$.search') IS NOT NULL AS searchable FROM scripts ORDER BY site, version DESC"),
    db.all("SELECT site, part, rehearsal, status, at FROM runs WHERE at > ? ORDER BY id DESC LIMIT 5000", later(now, -90 * DAY)),
    db.all('SELECT id, person, site, status, cycle, proof, submitted_at, next_at, law, updated_at FROM requests ORDER BY updated_at DESC LIMIT 400'),
    db.all('SELECT site, status, proof, count(*) AS n FROM requests GROUP BY site, status, proof'),
    db.all('SELECT id, at, level, kind, site, request, text FROM events ORDER BY id DESC LIMIT 400'),
    db.all('SELECT * FROM tasks WHERE done_at IS NULL ORDER BY id'),
    db.all('SELECT id, site, request, label, at FROM captures ORDER BY id DESC LIMIT 200'),
    db.all('SELECT id, request, site, at, kind, listing, control FROM evidence ORDER BY id DESC LIMIT 400'),
    db.all('SELECT site, kind, count(*) AS n, min(at) AS first, max(at) AS last FROM obstacles GROUP BY site, kind ORDER BY n DESC'),
    db.one('SELECT count(*) AS n, coalesce(sum(input_tokens), 0) AS input, coalesce(sum(output_tokens), 0) AS output FROM model_calls WHERE at > ?', later(now, -30 * DAY)),
    health(ctx),
    db.all('SELECT * FROM bumps ORDER BY last_at DESC'),
    db.all('SELECT * FROM bump_notes ORDER BY id'),
    isSending(db),
  ])
  const names = Object.fromEntries(sites.map((s) => [s.id, s.name]))
  const total = (match) => counts.filter(match).reduce((sum, c) => sum + c.n, 0)
  const rating = (r) => typeof r.rating === 'number' ? `${r.rating}% (${r.good} of ${r.total})` : r.total ? `${r.good} of ${r.total}` : 'none yet'

  return {
    overview: [{
      id: 'now', sendingOn: sending, bumps: bumps.filter((b) => b.state === 'new').length, ai: Boolean(ctx.model), healthy: ok.ok, problems: ok.problems.join('; '), lastTick: ok.lastTick ?? '', origin,
      looking: total((c) => c.status === 'finding'), notListed: total((c) => c.status === 'not_listed'),
      sending: total((c) => ['ready', 'submitting', 'waiting_email'].includes(c.status)), watching: total((c) => c.status === 'watching' && c.proof !== 'verified_gone'),
      gone: total((c) => c.proof === 'verified_gone'), unfinished: total((c) => c.status === 'needs_person'),
      modelCalls: calls.n, modelCost: `$${(calls.input * PRICE.input + calls.output * PRICE.output).toFixed(2)}`,
    }],
    sites: sites.map((s) => {
      const versions = scripts.filter((x) => x.site === s.id)
      const using = versions.find((x) => x.status === 'trial') ?? versions.find((x) => x.status === 'live')
      const mine = runs.filter((x) => x.site === s.id)
      const proofs = counts.filter((c) => c.site === s.id).flatMap((c) => Array(c.n).fill(c.proof))
      const { form, removal } = rateScript(mine.filter((x) => x.part === 'form'), proofs)
      const paused = [s.form_paused && `form: ${s.form_paused}`, s.search_paused && `search: ${s.search_paused}`].filter(Boolean).join('; ')
      const held = s.hold_until && s.hold_until > now
      return {
        id: s.id, name: s.name, version: using?.version ?? 0, origin: using?.origin ?? '',
        state: s.stopped ? 'Stopped' : paused ? 'Repairing' : held ? 'On hold' : using?.status === 'trial' ? 'On trial' : 'Working',
        reason: s.stopped ?? (paused || (held ? `Blocked ${s.blocks} times in a row` : using?.status === 'trial' ? `${using.wins} of 3 real runs worked` : '')),
        until: held ? s.hold_until : s.heal_at && paused ? s.heal_at : '',
        searchable: Boolean(using?.searchable), formRating: rating(form), goneRating: rating(removal), stopped: Boolean(s.stopped),
        checkedAt: s.probed_at ?? '',
      }
    }),
    versions: scripts.map((v) => ({
      id: `${v.site}:${v.version}`, site: v.site, version: v.version, status: v.status, origin: v.origin, at: v.created_at,
      changes: JSON.parse(v.changes).map((c) => `${c.means}: ${[].concat(c.was).join(' or ')} is now ${c.now}`).join('\n'),
    })),
    requests: requests.map((r) => ({
      id: r.id, person: r.person ? `Person ${r.person.slice(1, 5)}` : 'Forgotten', site: r.site, siteName: names[r.site], status: r.status === 'needs_person' && PROOF[r.proof] === PROOF.not_submitted ? 'Waiting for an answer' : STATUS[r.status], proof: PROOF[r.proof], round: r.cycle,
      sentAt: r.submitted_at ?? '', nextAt: ['watching', 'waiting_email', 'not_listed'].includes(r.status) ? r.next_at ?? '' : '', due: r.law ? JSON.parse(r.law).due ?? '' : '', updatedAt: r.updated_at,
    })),
    events: events.map((e) => ({ ...e, id: `e${String(e.id).padStart(9, '0')}`, site: e.site ?? '', request: e.request ?? '' })),
    tasks: tasks.map((t) => ({ id: `t${t.id}`, title: TASKS[t.kind].title, question: Boolean(TASKS[t.kind].question), reason: t.reason, site: t.site, siteName: names[t.site], request: t.request, at: t.created_at, url: `${origin}/task/${t.id}` })),
    bumps: bumps.map((b) => {
      const advice = JSON.parse(b.advice ?? 'null'), page = JSON.parse(b.page ?? 'null')
      return {
        id: `b${b.id}`, site: b.site, siteName: names[b.site], kind: b.kind, title: BUMPS[b.kind], reason: b.reason, state: b.state, stops: Boolean(b.stops), times: b.times, first: b.first_at, last: b.last_at,
        wording: JSON.parse(b.wording).map((t) => t.text).join('\n\n'), wordingMark: b.wording_mark ?? '', pageUrl: page?.url ?? '', collectedAt: b.collected_at ?? '',
        savedPage: page ? `${origin}/saved/${b.id}/page` : '', picture: b.capture ? `${origin}/capture/${b.capture}` : '',
        summary: advice?.summary ?? '', suggestion: advice?.suggestion ?? '', why: advice?.why ?? '', reading: Boolean(ctx.model && b.mark && b.mark !== b.advised_mark),
      }
    }),
    points: bumps.flatMap((b) => (JSON.parse(b.advice ?? 'null')?.points ?? []).map((p, i) => ({ id: `b${b.id}:${String(i).padStart(3, '0')}`, bump: `b${b.id}`, point: p.point, quote: p.quote }))),
    documents: bumps.flatMap((b) => JSON.parse(b.documents).map((d, i) => ({ id: `b${b.id}:${i}`, bump: `b${b.id}`, title: d.title, url: d.url, saved: d.file ? `${origin}/saved/${b.id}/${i}` : '', error: d.error ?? '' }))),
    notes: notes.map((n) => ({ id: `n${String(n.id).padStart(9, '0')}`, bump: `b${n.bump}`, who: n.who, text: n.text, at: n.at })),
    obstacles: obstacles.map((o) => ({ id: `${o.site}:${o.kind}`, site: o.site, title: OBSTACLES[o.kind], times: o.n, first: o.first, last: o.last })),
    captures: captures.map((c) => ({ id: `c${String(c.id).padStart(9, '0')}`, site: c.site, request: c.request ?? '', label: c.label, at: c.at, url: `${origin}/capture/${c.id}` })),
    evidence: evidence.map((e) => ({ id: `v${String(e.id).padStart(9, '0')}`, request: e.request.split(':')[0], round: Number(e.request.split(':')[1]), at: e.at, kind: e.kind, listing: e.listing ?? '', control: e.control ?? '' })),
  }
}
