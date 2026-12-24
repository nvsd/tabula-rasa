// Checks every site script against the rules. Run by npm run check and by CI.
import { SITES } from '../engine/sites.js'
import { problems } from '../engine/check.js'

const bad = SITES.flatMap(problems)
console.log(bad.length ? bad.join('\n') : `${SITES.length} site scripts pass`)
process.exitCode = bad.length ? 1 : 0
