// Times are ISO text in UTC everywhere, so they can be compared as they are
export const HOUR = 3600000
export const DAY = 24 * HOUR
export const later = (at, ms) => new Date(Date.parse(at) + ms).toISOString()
export const day = (at) => at.slice(0, 10)
