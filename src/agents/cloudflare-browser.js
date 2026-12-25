// Cloudflare's own browsers, which say openly that they are automated
export const cloudflare = (env) => ({
  // Loaded only here, because it exists only on Cloudflare
  open: async () => (await import('@cloudflare/playwright')).launch(env.BROWSER),
  async liveView(page) {
    const cdp = await page.context().newCDPSession(page)
    return (await cdp.send('Cloudflare.getLiveView', { mode: 'tab', expiresInMs: 10 * 60000 })).devtoolsFrontendUrl
  },
})
