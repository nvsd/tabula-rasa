// node dev/try.js <site>          fills in the live form with made-up details and stops before the button
// node dev/try.js <site> --saved  does the same on the saved copy of the form
import { readFileSync } from 'node:fs'
import { SITES } from '../engine/sites.js'
import { MADE_UP, runScript } from '../engine/run.js'
import { openBrowser } from './browser.js'

const [id, flag] = process.argv.slice(2)
const script = SITES.find((s) => s.id === id)
if (!script) throw new Error(`choose one of: ${SITES.map((s) => s.id).join(', ')}`)
const browser = await openBrowser({ headless: flag === '--saved' })
const page = await browser.newPage()
const html = flag === '--saved' ? readFileSync(new URL(`../engine/fixtures/${id}.html`, import.meta.url), 'utf8') : undefined
console.log(JSON.stringify(await runScript(page, script, MADE_UP, { html }), null, 2))
await browser.close()
