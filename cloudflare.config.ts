import { bindings, defineConfig, triggers } from 'cf/config'

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'tabula-rasa',
    entrypoint: 'src/worker.js',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    limits: { cpuMs: 120000 },
    observability: { enabled: true },
    assets: { runWorkerFirst: true },
    triggers: [
      triggers.scheduled({ schedule: '* * * * *' }),
      triggers.queue({ name: 'tabula-rasa-work', maxBatchSize: 1, maxBatchTimeout: 0, maxRetries: 0 }),
    ],
    env: {
      // Settings
      MAIL_DOMAIN: bindings.text(''),
      SEND_EMAIL: bindings.text('off'),
      CAPTCHA_AGENT: bindings.text('person'),
      REPAIR_AGENT: bindings.text('claude'),
      BROWSER_AGENT: bindings.text('cloudflare'),
      AI_GATEWAY: bindings.text('tabula-rasa'),
      // What it runs on. The id is also in the deploy script in package.json
      DB: bindings.d1({ name: 'tabula-rasa', id: 'cb723a9e-0631-4ba4-a016-ff63c7a0f29c' }),
      FILES: bindings.r2({ name: 'tabula-rasa-captures' }),
      WORK: bindings.queue({ name: 'tabula-rasa-work' }),
      BROWSER: bindings.browser({}),
      ASSETS: bindings.assets(),
      ...(mode !== 'demo' && { AI: bindings.ai() }), // it has no local version, so the demo runs without it
      EMAIL: bindings.sendEmail({}), // used only when SEND_EMAIL is "on". The sending domain has to be set up in Cloudflare first
    },
  },
}))
