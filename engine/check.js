// Rules every site script must pass before it can run, whoever or whatever wrote it.
export const FIELDS = ['firstName', 'lastName', 'fullName', 'middleInitial', 'street', 'city', 'state', 'stateName', 'zip', 'age', 'birthYear', 'email', 'phone', 'listingUrl']
const OPS = ['fill', 'choose', 'terms', 'submit']
// What happens after the first button, and what the form asks the broker to do
export const AFTER = ['sent', 'email_link', 'email_code', 'choose_record']
export const ASKS = ['opt_out', 'delete']
const STEP_KEYS = ['op', 'find', 'means', 'field', 'text', 'map', 'optional', 'allowHidden']

// Plain http is only for the mock broker on this machine
const secure = (url) => url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')
export const onSite = (script, address) => {
  try {
    const url = new URL(address)
    return secure(url) && script.hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))
  } catch { return false }
}

// search says how to look a person up. Either "url" is the address of their results, or a form is filled in: the one in
// "steps" (on the page "start"), or the script's own when its button only searches ("after" is "choose_record").
//   card      finds one result                    name   the person's own name inside a result
//   link      the link to their listing           next   links to further pages
//   total     where the site says how many        most   how many results the site ever shows
//   none      what it says when there are none    button removes one result, on "choose_record" sites
//   space     joins words in the address, as in /new-york
//   control   a common name the site always lists
// Without "next", "total" and "most", the first page is taken to be everything.
const SEARCH_KEYS = ['url', 'start', 'steps', 'card', 'name', 'link', 'next', 'total', 'most', 'none', 'button', 'space', 'control']
function searchProblems(script) {
  const { id, hosts, search } = script, out = []
  const say = (m) => out.push(`${id}: ${m}`)
  for (const k of Object.keys(search)) if (!SEARCH_KEYS.includes(k)) say(`search: unknown key "${k}"`)
  if (search.url !== undefined) {
    if (!hosts || !onSite({ hosts }, search.url.replace(/\{\w+\}/g, 'x'))) say('search address is outside the allowed sites')
    for (const [, k] of search.url.matchAll(/\{(\w+)\}/g)) if (!FIELDS.includes(k)) say(`search asks for a detail that is not allowed: ${k}`)
  } else {
    if (search.steps) out.push(...problems({ ...script, search: undefined, start: search.start ?? script.start, steps: search.steps }))
    else if (script.after !== 'choose_record') say('search needs an address or steps, because this form sends the request itself')
    if (!search.none) say('search by form needs the words the site uses when there are no results')
  }
  if (!Array.isArray(search.card) || !search.card.length || search.card.some((f) => typeof f !== 'string')) say('search needs a selector for one result')
  for (const k of ['name', 'link', 'next', 'total', 'none', 'button']) if (search[k] !== undefined && typeof search[k] !== 'string') say(`search "${k}" must be text`)
  if (search.most !== undefined && !(search.most > 0)) say('search "most" must be a number')
  if (search.space !== undefined && !['-', '+', '_'].includes(search.space)) say('search may only join words with - + or _')
  if (!['firstName', 'lastName', 'city', 'state'].every((k) => search.control?.[k])) say('search needs a control name, city and state')
  return out
}

// A form nobody has been able to open yet has "closed", which says why, in place of steps. The site can still be searched
// and written to, and the daily rehearsal notices when the form opens.
export function problems(script) {
  const out = []
  const say = (m) => out.push(`${script.id ?? 'script'}: ${m}`)
  let host = ''
  try {
    const url = new URL(script.start)
    host = url.hostname
    if (!secure(url)) say('start address must use https')
  } catch { say('start address is not valid') }
  if (!script.hosts?.some((h) => host === h || host.endsWith(`.${h}`))) say(`start address is outside the allowed sites: ${host}`)
  if (!AFTER.includes(script.after)) say(`"after" must be one of ${AFTER.join(', ')}`)
  if (!ASKS.includes(script.asks)) say(`"asks" must be one of ${ASKS.join(', ')}`)
  if (script.email !== undefined && !/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(script.email)) say('"email" must be one address')
  if (script.search) out.push(...searchProblems(script))
  if (script.closed !== undefined) {
    if (typeof script.closed !== 'string' || !script.closed) say('"closed" must say why the form cannot be opened')
    if (script.steps?.length !== 0) say('a closed form cannot have steps')
    if (script.after === 'choose_record') say('a closed form cannot be used to search')
    return out
  }
  if (!Array.isArray(script.steps) || !script.steps.length) return [...out, `${script.id}: no steps`]
  for (const [i, s] of script.steps.entries()) {
    const at = `step ${i + 1}`
    if (!OPS.includes(s.op)) say(`${at}: "${s.op}" is not allowed`)
    for (const k of Object.keys(s)) if (!STEP_KEYS.includes(k)) say(`${at}: unknown key "${k}"`)
    if (!Array.isArray(s.find) || !s.find.length || s.find.some((f) => typeof f !== 'string')) say(`${at}: needs at least one selector`)
    if (!s.means) say(`${at}: must say what it is for`)
    if (['fill', 'choose'].includes(s.op)) {
      if ((s.field === undefined) === (s.text === undefined)) say(`${at}: needs either a field or fixed text`)
      if (s.field !== undefined && !FIELDS.includes(s.field)) say(`${at}: asks for a detail that is not allowed: ${s.field}`)
      for (const [, k] of (s.text ?? '').matchAll(/\{(\w+)\}/g)) if (!FIELDS.includes(k)) say(`${at}: asks for a detail that is not allowed: ${k}`)
    }
  }
  if (script.steps.filter((s) => s.op === 'submit').length !== 1 || script.steps.at(-1).op !== 'submit') say('must end with its only submit step')
  return out
}

// A repair may change where things are on the page, and nothing else
export function repairProblems(before, after) {
  const shape = (s) => JSON.stringify({ ...s, version: 0, steps: s.steps.map((x) => ({ ...x, find: [] })), search: s.search && { ...s.search, card: [] } })
  return [...problems(after), ...(shape(before) === shape(after) ? [] : [`${before.id}: a repair may only change selectors`])]
}
