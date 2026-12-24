// Everything the pipeline needs from a browser. ctx.browser is any object with open(), which returns a Playwright
// browser, so the provider can be swapped in one place (src/worker.js).
import { inPage } from '../engine/run.js'
import { fingerprint } from './evidence.js'
import { seal } from './vault.js'

export async function withPage(ctx, work) {
  const browser = await ctx.browser.open()
  try {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 1000 } })
    return await work(await context.newPage())
  } finally { await browser.close().catch(() => {}) }
}

// A picture for the record, with personal details blanked and then encrypted. Losing one never fails the job.
// Blanking changes the page, so this has to be the last thing done with it.
export async function capture(ctx, page, { person = null, request = null, site, label, secrets = [] }) {
  try {
    await inPage(page, 'mask', secrets.filter(Boolean))
    const image = await page.screenshot({ type: 'jpeg', quality: 60, timeout: 15000 })
    const at = ctx.now()
    const file = `${person ? `people/${person.id}` : 'rehearsals'}/${fingerprint(image).slice(0, 24)}`
    const text = Buffer.from(image).toString('base64')
    await ctx.files.put(file, person ? seal(ctx.config.masterKey, person, text) : text)
    await ctx.db.run('INSERT INTO captures (person, request, site, label, at, file) VALUES (?, ?, ?, ?, ?, ?)', person?.id ?? null, request, site, label, at, file)
    return image
  } catch { return null }
}
