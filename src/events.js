// The record of what happened: one row for the dashboard and one line of JSON for Cloudflare's logs.
export async function event(ctx, level, kind, text, { site = null, request = null, ...data } = {}) {
  const at = ctx.now()
  const more = Object.keys(data).length ? JSON.stringify(data) : null
  await ctx.db.run('INSERT INTO events (at, level, kind, site, request, text, data) VALUES (?, ?, ?, ?, ?, ?, ?)', at, level, kind, site, request, text, more)
  if (!ctx.config.quiet) console.log(JSON.stringify({ at, level, kind, site, request, text, ...data }))
}

// Alerts are sent from the table, so one raised while the webhook is down still goes out later
export async function sendAlerts({ db, config, now }) {
  if (!config.alertWebhook) return
  for (const e of await db.all("SELECT * FROM events WHERE level = 'alert' AND notified_at IS NULL ORDER BY id LIMIT 20")) {
    const text = `${e.site ? `${e.site}: ` : ''}${e.text}`
    const response = await fetch(config.alertWebhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(10000) })
    if (!response.ok) throw new Error(`the alert webhook answered ${response.status}`)
    await db.run('UPDATE events SET notified_at = ? WHERE id = ?', now(), e.id)
  }
}
