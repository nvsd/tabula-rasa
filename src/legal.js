// Connects a request to the rules in engine/laws.js. States with no rules yet are still asked, just with no deadline.
import { RULES, addDays, newRequest, senders, step } from '../engine/laws.js'
import { day } from './time.js'

export function request(r, person, asks) {
  if (!RULES.states[person.state]?.requests[asks]) return null
  return step(newRequest({ id: r.id, site: r.site, state: person.state, kind: asks }), { type: 'permit', on: day(person.permitted_at), permission: `person ${person.id}` })
}
// Where the law gives an agent no right to send this kind of request, it still goes out with the customer's permission,
// but there is no deadline to hold the site to
export const send = (permit, at) => permit && senders(permit).includes('us') ? step(permit, { type: 'send', on: day(at), by: 'us' }) : null
export const lateFrom = (permit) => permit?.due ? addDays(permit.due, RULES.graceDays + 1) : null
const move = (json, event) => {
  if (!json) return json
  try { return JSON.stringify(step(JSON.parse(json), event)) } catch { return json } // already settled
}
export const removed = (json, at) => move(json, { type: 'removed', on: day(at) })
export const checkDue = (json, at) => move(json, { type: 'check', on: day(at) })
