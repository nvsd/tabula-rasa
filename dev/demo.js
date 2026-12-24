// npm run demo: the whole pipeline on this machine, against pretend brokers and with made-up people.
// Open http://localhost:8787 and sign in with the password it prints. Nothing leaves this machine.
import { spawn, spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { pretendBroker } from './pretend-broker.js'

const PASSWORD = 'demo password for this machine', URL_ = 'http://localhost:8787', STATE = '.wrangler/demo'
rmSync(STATE, { recursive: true, force: true })
const one = await pretendBroker('northside'), two = await pretendBroker('lookup'), three = await pretendBroker('finder'), four = await pretendBroker('archive')
two.site.form = 'renamed' // changed since its script was written, so it has to be repaired
three.site.form = 'captcha'
four.site.form = 'terms'
const sites = [one, two, three, four].map((b) => ({ ...b.script, name: { northside: 'Northside Records', lookup: 'Lookup Pages', finder: 'Finder Files', archive: 'Public Archive' }[b.script.id] }))
const vars = { MASTER_KEY: Buffer.alloc(32, 1).toString('base64'), ADMIN_PASSWORD: PASSWORD, DEMO_SITES: JSON.stringify(sites), PAGE_SETTLE_MS: '200' }
writeFileSync('.wrangler/demo.env', Object.entries(vars).map(([k, v]) => `${k}='${v}'`).join('\n'))
const wrangler = (...args) => ['node_modules/wrangler/bin/wrangler.js', ...args, '--persist-to', STATE]
spawnSync(process.execPath, wrangler('d1', 'migrations', 'apply', 'DB', '--local'), { stdio: 'inherit' })
const dev = spawn(process.execPath, wrangler('dev', '--port', '8787', '--env-file', '.wrangler/demo.env', '--show-interactive-dev-session=false'), { stdio: 'inherit' })
const stop = () => { dev.kill(); process.exit() }
process.on('SIGINT', stop); process.on('SIGTERM', stop)

const minute = () => fetch(`${URL_}/cdn-cgi/handler/scheduled`).catch(() => {})
for (let i = 0; i < 60; i++) { if (await fetch(`${URL_}/healthz`).catch(() => null)) break; await new Promise((done) => setTimeout(done, 500)) }
await minute()
const form = (values) => ({ method: 'POST', redirect: 'manual', headers: { origin: URL_, cookie }, body: new URLSearchParams(values) })
let cookie = ''
cookie = (await fetch(`${URL_}/login`, form({ password: PASSWORD }))).headers.get('set-cookie').split(';')[0]
const person = { firstName: 'Riley', lastName: 'Sample', city: 'Sacramento', state: 'CA', email: 'riley@example.com', birthYear: '1986', permission: 'yes' }
await fetch(`${URL_}/sync/push`, { method: 'POST', headers: { origin: URL_, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ clientId: 'demo', mutations: [{ id: 1, name: 'setSending', input: { on: true } }] }) })
console.log('Added a made-up person:', (await fetch(`${URL_}/people`, form(person))).status === 303)
await minute()
console.log(`\nReady: ${URL_}  password: ${PASSWORD}\n`)
setInterval(minute, 60000)
