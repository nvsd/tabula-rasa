const oneOf = (value, list) => { if (!list.includes(value)) throw new Error(`"${value}" is not one of: ${list.join(', ')}`); return value }

// Everything that can be set from outside. Settings are in wrangler.jsonc, secrets are set with "wrangler secret put".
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
    acceptTerms: oneOf(env.ACCEPT_TERMS || 'none', ['none', 'plain', 'all']), // plain: all but those that give up the right to sue
    model: env.MODEL || 'claude-opus-5-6',
    modelKey: env.ANTHROPIC_API_KEY || null,         // without it, repairs use label matching only
    settle: Number(env.PAGE_SETTLE_MS ?? 3000),
  }
}
