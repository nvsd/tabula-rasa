// How far each script can be trusted, from its own results.
export const MIN_RUNS = 20

// Low end of the 95% Wilson range, so 3 out of 3 does not look better than 95 out of 100
export function lowEnd(good, total, z = 1.96) {
  if (!total) return 0
  const p = good / total
  return Math.max(0, (p + z * z / (2 * total) - z * Math.sqrt((p * (1 - p) + z * z / (4 * total)) / total)) / (1 + z * z / total))
}

const rate = (good, total) => total < MIN_RUNS ? { good, total, rating: 'not enough data' }
  : { good, total, rating: Math.round(100 * good / total), atLeast: Math.round(100 * lowEnd(good, total)) }

// run: { status, reason, at }. Waiting on the customer is not the script's failure; a bot check is counted apart.
export function rateScript(runs, takedowns = []) {
  const tried = runs.filter((r) => ['ready', 'needs_customer', 'broken'].includes(r.status))
  const judged = takedowns.filter((t) => ['verified_gone', 'still_public', 'came_back'].includes(t))
  return {
    form: rate(tried.filter((r) => r.status !== 'broken').length, tried.length),
    removal: rate(judged.filter((t) => t === 'verified_gone').length, judged.length),
    blocked: runs.filter((r) => r.status === 'blocked').length,
  }
}

// Stop using a script for everyone after two failures in a row, or when it drops well below its usual rate
export function shouldPause(runs) {
  const tried = runs.filter((r) => r.status !== 'blocked').sort((a, b) => (a.at < b.at ? 1 : -1))
  if (tried.length >= 2 && tried.slice(0, 2).every((r) => r.status === 'broken')) return 'failed twice in a row'
  const recent = tried.slice(0, 20), before = tried.slice(20)
  const ok = (list) => list.filter((r) => r.status !== 'broken').length / list.length
  if (recent.length === 20 && before.length >= MIN_RUNS && ok(recent) < ok(before) - 0.2) return 'success rate dropped'
  return null
}
