import { defineWranglerConfig } from 'wrangler/experimental-config'

// cf bundles the Worker with the wrangler package. These are the settings for that step
export default defineWranglerConfig({
  keepNames: false, // engine/page.js is sent into web pages as text, so the bundler must not add its own helpers to it
  assetsDirectory: 'dashboard/dist',
})
