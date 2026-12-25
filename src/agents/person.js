// Someone on the team opens the running browser from the dashboard and does the check there
const PATIENCE = 8 * 60000 // a job may run for 15 minutes in all

export const person = {
  attended: true,
  async work({ liveView, share, solved }) {
    const link = await liveView()
    if (!link) throw new Error('this browser cannot be opened from outside. That only works on Cloudflare')
    await share(link)
    await solved(PATIENCE)
  },
}
