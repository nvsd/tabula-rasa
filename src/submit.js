// The only place that presses a broker's button. src/stages.js calls it once per request and cycle.
// One press can still reach the broker twice: Chrome resends a form by itself when the connection drops unanswered.
import { inPage } from '../engine/run.js'

export async function press(page, selector, settle) {
  const before = await inPage(page, 'said')
  const matches = page.locator(selector)
  const button = await matches.count() === 1 ? matches : matches.filter({ visible: true })
  await button.click({ timeout: 10000 })
  await page.waitForLoadState('domcontentloaded').catch(() => {})
  await page.waitForTimeout(settle)
  return look(page, before, selector)
}

export async function look(page, before, selector) {
  // The page may still be moving on when we ask, so ask twice before giving up
  for (let i = 0; i < 2; i++) {
    try { return await inPage(page, 'outcome', before, selector) } catch (error) {
      if (/stopped responding/.test(error.message)) break
      await page.waitForTimeout(1000)
    }
  }
  return { result: 'unclear', reason: 'the site did not answer after the click' }
}
