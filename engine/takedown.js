// Decides what we can honestly say about one listing, from dated checks of the broker's public site.
const DAY = 86400000
export const CHECK_DAYS = [3, 14, 45]

// check: { at, listing: 'found' | 'not_found' | 'error', control: 'found' | 'not_found' }
// "control" is a listing known to exist. If the search cannot find that one, it proves nothing about ours.
export const usable = (c) => c.listing === 'found' || (c.listing === 'not_found' && c.control === 'found')

export function takedownStatus({ searchable = true, submittedAt, checks = [], now }) {
  if (!submittedAt) return 'not_submitted'
  if (!searchable) return 'cannot_verify'
  const age = (at) => (new Date(at) - new Date(submittedAt)) / DAY
  const good = checks.filter((c) => usable(c) && age(c.at) >= 0).sort((a, b) => new Date(a.at) - new Date(b.at))
  const last = good.at(-1)
  if (!last) return checks.length ? 'cannot_verify' : 'submitted'
  if (last.listing === 'found') {
    if (good.some((c) => c.listing === 'not_found')) return 'came_back'
    return age(last.at) >= 45 ? 'still_public' : 'submitted'
  }
  if (age(last.at) >= 45) return 'verified_gone'
  // An old "not found" says little once the 45-day check is overdue
  return now && age(now) >= 60 ? 'check_overdue' : 'gone_so_far'
}

export function nextCheck({ submittedAt, checks = [] }) {
  const done = checks.filter(usable).map((c) => (new Date(c.at) - new Date(submittedAt)) / DAY)
  const day = CHECK_DAYS.find((d) => !done.some((x) => x >= d))
  // After the first three, look again every 90 days in case the listing returns
  const due = day ?? Math.max(...done) + 90
  return new Date(+new Date(submittedAt) + due * DAY).toISOString()
}

// Counts and dates only, with nothing about any customer
export function brokerCounts(requests, now) {
  const out = {}
  for (const r of requests.filter((x) => x.submittedAt)) {
    const b = (out[r.site] ??= { site: r.site, sent: 0, answered: 0, verifiedGone: 0, stillPublicAfter45Days: 0, cameBack: 0, cannotVerify: 0, firstSent: null, lastSent: null })
    const status = takedownStatus({ ...r, now })
    const day = r.submittedAt.slice(0, 10)
    b.sent++
    if (r.answeredAt) b.answered++
    if (status === 'verified_gone') b.verifiedGone++
    if (status === 'still_public') b.stillPublicAfter45Days++
    if (status === 'came_back') b.cameBack++
    if (status === 'cannot_verify') b.cannotVerify++
    if (!b.firstSent || day < b.firstSent) b.firstSent = day
    if (!b.lastSent || day > b.lastSent) b.lastSent = day
  }
  return Object.values(out)
}
