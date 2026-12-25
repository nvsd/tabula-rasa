// Everything that can be set from outside. Settings are in cloudflare.config.ts, secrets are set with "cf workers secrets update".
export function loadConfig(env) {
  const need = (k) => { if (!env[k]) throw new Error(`Set ${k}. See the README`); return env[k] }
  const masterKey = Buffer.from(need('MASTER_KEY'), 'base64')
  if (masterKey.length !== 32) throw new Error('MASTER_KEY must be 32 random bytes in base64')
  const adminPassword = need('ADMIN_PASSWORD')
  if (adminPassword.length < 16) throw new Error('ADMIN_PASSWORD must be at least 16 characters')
  return {
    masterKey, adminPassword,
    mailDomain: env.MAIL_DOMAIN || null,             // brokers write to <request id>@this
    alertWebhook: env.ALERT_WEBHOOK || null,         // Slack, Discord or anything that takes {"text": ...}
    sendEmail: env.SEND_EMAIL === 'on',              // write to brokers whose form cannot be used
    captchaAgent: env.CAPTCHA_AGENT || 'person',     // names from src/agents.js
    repairAgent: env.REPAIR_AGENT || 'claude',
    browserAgent: env.BROWSER_AGENT || 'cloudflare',
    model: env.MODEL || 'anthropic/claude-opus-5.5', // 5.6 needs data retention, which Cloudflare's credits do not have
    gateway: env.AI_GATEWAY || 'tabula-rasa',        // the Cloudflare AI Gateway every model call goes through
    settle: Number(env.PAGE_SETTLE_MS ?? 3000),
  }
}
