// One request to one broker, as a state machine. Dates are plain days, YYYY-MM-DD.
// The rules and their sources are in laws/rules.json. Nothing here sends anything.
import RULES from './laws/rules.json' with { type: 'json' }

export { RULES }
export const FINAL = ['done', 'closed', 'withdrawn']

// What can happen in each state. "check" is the daily look at the calendar.
export const EVENTS = {
  draft: ['permit', 'withdraw'],
  permitted: ['send', 'withdraw'],
  waiting: ['receipt', 'extend', 'ask_customer', 'removed', 'refuse', 'check', 'withdraw'],
  needs_customer: ['customer_answered', 'removed', 'refuse', 'withdraw'],
  overdue: ['removed', 'refuse', 'complain', 'withdraw'],
  refused: ['appeal', 'complain', 'withdraw'],
  appealing: ['extend', 'removed', 'refuse', 'check', 'withdraw'],
  complaint_ready: ['removed', 'close', 'withdraw'],
  done: [], closed: [], withdrawn: [],
}

export function addDays(day, count, unit = 'calendar') {
  const d = new Date(`${day}T00:00:00Z`)
  for (let left = count; left > 0;) {
    d.setUTCDate(d.getUTCDate() + 1)
    // Public holidays are not skipped. graceDays in rules.json covers them.
    if (unit === 'calendar' || ![0, 6].includes(d.getUTCDay())) left--
  }
  return d.toISOString().slice(0, 10)
}

const ruleFor = (r) => RULES.states[r.state].requests[r.kind]
const deadline = (rule, from) => rule && addDays(from, rule.days, rule.unit)

export function newRequest({ id, site, state, kind }) {
  if (!RULES.states[state]) throw new Error(`no rules for ${state} yet`)
  if (!RULES.states[state].requests[kind]) throw new Error(`${state} has no ${kind} request`)
  return { id, site, state, kind, status: 'draft', permission: null, sentBy: null, due: null, extended: false, appealed: false, history: [] }
}

// Who has to send it: some states let an agent opt a customer out but not ask for deletion
export const senders = (r) => ruleFor(r).agentMaySend ? ['us', 'customer'] : ['customer']

export function step(r, event) {
  if (!EVENTS[r.status].includes(event.type)) throw new Error(`"${event.type}" cannot happen while ${r.status}`)
  const last = r.history.at(-1)
  if (last && event.on < last.on) throw new Error('events must be in date order')
  const rule = ruleFor(r)
  const next = { ...r, history: [...r.history, { type: event.type, on: event.on }] }
  const go = (status, more = {}) => Object.assign(next, { status }, more)

  switch (event.type) {
    case 'permit':
      if (!event.permission) throw new Error('needs a reference to the signed permission')
      return go('permitted', { permission: event.permission })
    case 'send':
      if (!r.permission) throw new Error('the customer has not given permission')
      if (!senders(r).includes(event.by)) throw new Error(`in ${r.state} the customer has to send a ${r.kind} request`)
      if (rule.startsOn && event.on < rule.startsOn) throw new Error(`not available before ${rule.startsOn}`)
      return go('waiting', { sentBy: event.by, due: deadline(rule.respond, event.on) })
    case 'receipt':
      return next
    case 'extend': {
      const extra = (r.status === 'appealing' ? rule.appeal : rule.respond)?.extend
      if (!extra || r.extended) throw new Error('no extension is allowed here')
      if (event.on > r.due) throw new Error('the extension notice came after the deadline')
      return go(r.status, { due: addDays(r.due, extra), extended: true })
    }
    case 'ask_customer':
      return go('needs_customer')
    case 'customer_answered':
      // Whether the clock stops while the broker checks identity is a question for the lawyer. It keeps running here.
      return go('waiting')
    case 'removed':
      return go('done', { due: null })
    case 'refuse':
      return r.appealed ? go('complaint_ready', { due: null }) : go('refused', { due: null })
    case 'appeal':
      if (!rule.appeal) throw new Error(`${r.state} sets no appeal for this request`)
      if (r.appealed) throw new Error('already appealed')
      return go('appealing', { due: deadline(rule.appeal, event.on), appealed: true, extended: false })
    case 'check':
      if (!r.due || event.on <= addDays(r.due, RULES.graceDays)) return r
      return r.status === 'appealing' ? go('complaint_ready') : go('overdue')
    case 'complain':
      return go('complaint_ready')
    case 'close':
      return go('closed')
    case 'withdraw':
      return go('withdrawn', { due: null })
  }
}

export const sourcesFor = (r) => ruleFor(r).sources.map((id) => RULES.sources[id])
