// Adding a customer, and forgetting one
import { randomBytes } from 'node:crypto'
import { event } from './events.js'
import { newKey, seal } from './vault.js'

export const PERMISSION = 'I ask you to find my listings on people-search sites and to send opt-out and deletion requests for me, using the details I gave.'
const NEEDED = ['firstName', 'lastName', 'city', 'state', 'stateName', 'email']
const ALLOWED = [...NEEDED, 'middleInitial', 'street', 'zip', 'age', 'birthYear', 'phone']
const STATES = 'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC District of Columbia,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'
export const STATE_NAMES = Object.fromEntries(STATES.split(',').map((s) => [s.slice(0, 2), s.slice(3)]))
const newId = (letter) => letter + randomBytes(8).toString('hex')

export async function addPerson(ctx, input, permission) {
  if (permission !== PERMISSION) throw new Error('the person has to agree to the permission first')
  const given = { ...input, state: String(input.state ?? '').trim().toUpperCase() }
  given.stateName = STATE_NAMES[given.state]
  const who = Object.fromEntries(ALLOWED.map((k) => [k, String(given[k] ?? '').trim().slice(0, 200)]).filter(([, v]) => v))
  const missing = NEEDED.filter((k) => !who[k])
  if (missing.length) throw new Error(`missing or not valid: ${missing.join(', ')}`)
  who.fullName = [who.firstName, who.middleInitial, who.lastName].filter(Boolean).join(' ')
  const now = ctx.now()
  const person = { id: newId('p'), sealed_key: newKey(ctx.config.masterKey) }
  const sites = await ctx.db.all('SELECT id FROM sites')
  await ctx.db.batch([
    ['INSERT INTO people (id, sealed_key, sealed_details, state, permission, permitted_at) VALUES (?, ?, ?, ?, ?, ?)', person.id, person.sealed_key, seal(ctx.config.masterKey, person, who), who.state, permission, now],
    ...sites.map((s) => ["INSERT INTO requests (id, person, site, status, created_at, updated_at) VALUES (?, ?, ?, 'finding', ?, ?)", newId('r'), person.id, s.id, now, now]),
  ])
  await event(ctx, 'info', 'person_added', `Added a person in ${who.state}. Looking on ${sites.length} sites`)
  return person.id
}

// Sites added later apply to everyone who is already here
export const enrolEveryone = (ctx) => ctx.db.run(`
  INSERT INTO requests (id, person, site, status, created_at, updated_at)
  SELECT 'r' || lower(hex(randomblob(8))), p.id, s.id, 'finding', ?, ? FROM people p CROSS JOIN sites s
  WHERE NOT EXISTS (SELECT 1 FROM requests r WHERE r.person = p.id AND r.site = s.id)`, ctx.now(), ctx.now())

// Deletes everything that says who they were. The dated proof stays, and it names nobody.
export async function forget(ctx, id) {
  const files = await ctx.db.all('SELECT file FROM captures WHERE person = ?', id)
  for (const { file } of files) await ctx.files.delete(file)
  await ctx.db.batch([
    ["UPDATE tasks SET done_at = ?, answer = 'forgotten' WHERE done_at IS NULL AND request IN (SELECT id FROM requests WHERE person = ?)", ctx.now(), id],
    ["UPDATE requests SET status = 'stopped', sealed_listing = NULL, sealed_candidates = NULL, sealed_confirm = NULL, sealed_live = NULL, updated_at = ? WHERE person = ?", ctx.now(), id],
    ['DELETE FROM people WHERE id = ?', id],
  ])
  await event(ctx, 'info', 'person_forgotten', 'Deleted a person’s details')
}
