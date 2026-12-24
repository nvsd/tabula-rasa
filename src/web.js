// Every address the Worker answers. All of them need the password except /healthz and the sign-in page.
import { createHmac, timingSafeEqual } from 'node:crypto'
import * as pages from './pages.js'
import { pull, push, stream } from './sync.js'
import { fingerprint } from './evidence.js'
import { obstaclesCsv } from './obstacles.js'
import { health } from './view.js'

const WEEK = 7 * 86400
const same = (a, b) => timingSafeEqual(Buffer.from(fingerprint(a)), Buffer.from(fingerprint(b)))
// Changing the password signs everyone out
const sign = (config, until) => createHmac('sha256', config.masterKey).update(`session ${until} ${config.adminPassword}`).digest('hex')

function signedIn(request, config) {
  const [until, mac] = (request.headers.get('cookie')?.match(/(?:^|; )session=([^;]+)/)?.[1] ?? '').split('.')
  return Number(until) > Date.now() / 1000 && same(mac ?? '', sign(config, until))
}

async function signIn(request, config, url) {
  const given = (await request.formData()).get('password') ?? ''
  if (!same(given, config.adminPassword)) {
    await new Promise((done) => setTimeout(done, 1000)) // slows down guessing
    return pages.loginPage(true)
  }
  const until = Math.floor(Date.now() / 1000) + WEEK
  const secure = url.protocol === 'https:' ? '; Secure' : ''
  return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': `session=${until}.${sign(config, until)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${WEEK}${secure}` } })
}

const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } })

export async function answer(request, ctx, assets) {
  const url = new URL(request.url)
  const post = request.method === 'POST'
  const path = url.pathname
  if (path === '/healthz') { const h = await health(ctx); return json({ ok: h.ok, problems: h.problems }, h.ok ? 200 : 503) }
  if (path === '/login' && post) return signIn(request, ctx.config, url)
  if (!signedIn(request, ctx.config)) return path.startsWith('/sync/') ? json({ error: 'sign in again' }, 401) : pages.loginPage()
  // The cookie is never sent from other sites. This also covers other addresses on the same domain.
  if (post && request.headers.get('origin') !== url.origin) return json({ error: 'wrong origin' }, 403)

  if (path === '/sync/pull' && post) return json(await pull(ctx, await request.json(), url.origin))
  if (path === '/sync/push' && post) return json(await push(ctx, await request.json()))
  if (path === '/sync/stream') return stream(ctx)
  if (path.startsWith('/sync/')) return json({ error: 'not here' }, 404)
  try {
    const [, what, id, more] = path.split('/')
    if (what === 'task' && id) return post ? await pages.saveTask(ctx, Number(id), await request.formData()) : await pages.taskPage(ctx, Number(id))
    if (what === 'help' && id) return await pages.helpPage(ctx, id)
    if (path === '/obstacles.csv') return new Response(await obstaclesCsv(ctx), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="obstacles.csv"', 'cache-control': 'no-store' } })
    if (what === 'capture' && id) return await pages.capturePage(ctx, Number(id))
    if (what === 'saved' && id && more) return await pages.savedPage(ctx, Number(id), more)
    if (what === 'people' && !id) return post ? await pages.savePerson(ctx, await request.formData()) : pages.personPage()
    if (what === 'people' && more === 'forget' && post) return await pages.saveForget(ctx, id, await request.formData())
  } catch (error) { return pages.errorPage(error.message) }
  return assets(request)
}
