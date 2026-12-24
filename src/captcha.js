// Gets a filled-in form past a check that is meant for people, by handing the page to whichever agent is chosen.
import { inPage } from '../engine/run.js'
import { person } from './agents/person.js'
import { event } from './events.js'
import { scrub, seal } from './vault.js'

const LONGEST = 10 * 60000

// Returns 'solved', 'waiting' when nobody has started on it, 'failed', or 'left' when the form is no longer there
export async function passCheck(ctx, page, { r, person: customer, script, button, who }) {
  const ready = r.helper_until && r.helper_until > ctx.now()
  // Once somebody has said they are ready it is theirs, whichever agent normally does this
  const agent = ready ? person : ctx.captchaAgent
  if (agent.attended && !ready) return 'waiting'
  const isSolved = async () => Boolean((await inPage(page, 'captcha'))?.solved)
  const here = async () => { try { return await inPage(page, 'finds', button) } catch { return false } }
  const solved = async (ms) => {
    for (const end = Date.now() + Math.min(ms, LONGEST); Date.now() < end; await page.waitForTimeout(1000)) if (!await here() || await isSolved()) break
    return await here() && isSolved()
  }
  const share = (link) => ctx.db.run('UPDATE requests SET sealed_live = ? WHERE id = ?', seal(ctx.config.masterKey, customer, link), r.id)
  const liveView = async () => { try { return await ctx.browser.liveView?.(page) ?? null } catch { return null } }
  let timer, gaveUp = false
  try {
    await inPage(page, 'hold', button)
    await Promise.race([agent.work({ page, site: script.site, share, liveView, solved }), new Promise((_, no) => { timer = setTimeout(no, LONGEST, new Error('it took too long')) })])
  } catch (error) {
    gaveUp = true // it may still be busy with the page, so the button stays held
    await event(ctx, 'warn', 'captcha_agent_failed', `The human check was not done: ${scrub(error, Object.values(who))}`, { site: r.site, request: r.id })
  } finally {
    clearTimeout(timer)
    await ctx.db.run('UPDATE requests SET sealed_live = NULL, helper_until = NULL WHERE id = ?', r.id)
  }
  if (!await here()) return 'left'
  if (gaveUp || !await isSolved()) return 'failed'
  await inPage(page, 'release')
  return 'solved'
}
