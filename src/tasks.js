// Where the pipeline stops, and what each answer does.
import { event } from './events.js'
import { noteObstacle } from './obstacles.js'
import { idOf, keyOf, listed, load, sent, update } from './stages.js'
import { later } from './time.js'
import { open } from './vault.js'

// Questions wait for an answer. Everything else is a result: the pipeline could not finish and says why. Nobody is
// expected to take over the browser. Staff can still try again, or note that they finished it another way.
const RESULT = ['retry', 'sent', 'stop']
export const TASKS = {
  find_listing: { title: 'Find the listing', question: true, answers: ['listing', 'none', 'stop'] },
  choose_match: { title: 'Pick the right listing', question: true, answers: ['pick', 'none', 'stop'] },
  read_email: { title: 'Read the site’s email', question: true, answers: ['wait', 'retry', 'stop'] },
  captcha: { title: 'Human check', question: true, answers: ['ready', 'sent', 'stop'] },
  terms: { title: 'Stopped: the site’s terms', answers: RESULT },
  photo_id: { title: 'Stopped: asks for ID', answers: RESULT },
  blocked: { title: 'Stopped: browser blocked', answers: RESULT },
  refused_state: { title: 'Refused: state not covered', answers: RESULT },
  email_step: { title: 'Stopped: waiting on an email step', answers: RESULT },
  choose_record: { title: 'Stopped: could not pick the record', answers: RESULT },
  not_accepted: { title: 'Stopped: the site refused the form', answers: RESULT },
}

export async function needPerson(ctx, r, kind, reason) {
  await noteObstacle(ctx, r.site, kind, keyOf(r), reason)
  await update(ctx, r, { status: 'needs_person', submitting_at: null, ...(!TASKS[kind].question && { proof: kind }) })
  await ctx.db.run("UPDATE tasks SET done_at = ?, answer = 'overtaken' WHERE request = ? AND done_at IS NULL", ctx.now(), r.id)
  await addTask(ctx, r, kind, reason)
  await event(ctx, 'warn', TASKS[kind].question ? 'question' : 'could_not_finish', `${TASKS[kind].title}. ${reason}`, { site: r.site, request: r.id, task: kind })
}

const addTask = (ctx, r, kind, reason) => ctx.db.run('INSERT INTO tasks (request, site, kind, reason, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', r.id, r.site, kind, reason, ctx.now())

// The site wrote something. The request carries on while somebody has a look.
export async function showEmail(ctx, r, reason) {
  await addTask(ctx, r, 'read_email', reason)
  await event(ctx, 'warn', 'question', `${TASKS.read_email.title}. ${reason}`, { site: r.site, request: r.id, task: 'read_email' })
}

export async function answerTask(ctx, id, answer, value) {
  const task = await ctx.db.one('SELECT * FROM tasks WHERE id = ? AND done_at IS NULL', id)
  if (!task) throw new Error('that step is already done')
  if (!TASKS[task.kind].answers.includes(answer)) throw new Error('that is not one of the choices')
  const it = await load(ctx, task.request, 'needs_person', ...(task.kind === 'read_email' ? ['waiting_email', 'watching'] : []))
  if (!it) throw new Error('that request has moved on')
  let picked
  if (answer === 'pick') {
    const all = open(ctx.config.masterKey, it.person, it.r.sealed_candidates) ?? []
    if (!all[Number(value)]) throw new Error('choose one of the listings')
    picked = { ...all[Number(value)], others: all.filter((_, i) => i !== Number(value)).map(idOf) }
  }
  if (answer === 'listing') {
    if (!/^https:\/\/\S+$/.test(value ?? '')) throw new Error('enter the full address of the listing, starting with https://')
    picked = { url: value }
  }
  if (!await ctx.db.run('UPDATE tasks SET done_at = ?, answer = ? WHERE id = ? AND done_at IS NULL', ctx.now(), answer, id)) return
  await event(ctx, 'info', 'task_done', `${TASKS[task.kind].title}: ${answer}`, { site: task.site, request: task.request })
  if (picked) return listed(ctx, it, picked, 'A person picked the listing')
  // The form is filled in again for them, because a browser cannot be kept open for hours
  if (answer === 'ready') return update(ctx, it.r, { status: 'ready', helper_until: later(ctx.now(), 15 * 60000) })
  if (answer === 'sent') return sent(ctx, it, 'sent_by_person')
  if (answer === 'wait') return
  if (answer === 'retry') {
    // After a request went out, trying again is a new round with its own proof
    const again = await ctx.db.one('SELECT 1 FROM evidence WHERE request = ?', keyOf(it.r))
    return update(ctx, it.r, { status: 'ready', tries: 0, submitted_at: null, law: null, law_due: null, proof: 'not_submitted', ...(again && { cycle: it.r.cycle + 1 }) })
  }
  if (answer === 'none') return update(ctx, it.r, { status: 'not_listed', sealed_candidates: null, next_at: new Date(Date.parse(ctx.now()) + 90 * 86400000).toISOString() })
  return update(ctx, it.r, { status: 'stopped' })
}

// An email link that never arrived
export async function lateEmails(ctx) {
  for (const r of await ctx.db.all("SELECT * FROM requests WHERE status = 'waiting_email' AND sealed_confirm IS NULL AND next_at <= ?", ctx.now())) {
    await needPerson(ctx, r, 'email_step', 'The site’s email did not arrive within 3 days')
  }
}
