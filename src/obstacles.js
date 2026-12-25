import { noteBump } from './bumps.js'

// Every way a site has made it hard to opt out, dated and without names, so a complaint can be backed up.
export const OBSTACLES = {
  captcha: 'A check meant for people', blocked: 'Blocks our browser', terms: 'Asks people to accept terms first', photo_id: 'Asks for ID',
  refused_state: 'Refuses people from some states', not_accepted: 'Refused a filled-in form', keeps_returning: 'Listing still up after we sent the request',
}

// "about" is what it happened to. The same thing is noted once per request and round, or once a day for a whole site.
export async function noteObstacle(ctx, site, kind, about, reason) {
  await noteBump(ctx, site, kind, reason)
  if (OBSTACLES[kind]) await ctx.db.run('INSERT INTO obstacles (site, kind, about, reason, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', site, kind, about, reason, ctx.now())
}

const cell = (v) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`
export async function obstaclesCsv(ctx) {
  const list = await ctx.db.all('SELECT o.at, s.name, o.kind, o.reason, o.about FROM obstacles o JOIN sites s ON s.id = o.site ORDER BY s.name, o.at')
  return [['When (UTC)', 'Site', 'Obstacle', 'Details', 'Reference'], ...list.map((o) => [o.at, o.name, OBSTACLES[o.kind], o.reason, o.about])].map((row) => row.map(cell).join(',')).join('\r\n')
}
