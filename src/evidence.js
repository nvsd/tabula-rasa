// Dated proof for each request. Rows are chained, so changing or removing one shows.
import { createHash } from 'node:crypto'

export const fingerprint = (data) => createHash('sha256').update(data).digest('hex')
const START = '0'.repeat(64)
const seal = (prev, e) => fingerprint(JSON.stringify([prev, e.request, e.site, e.at, e.kind, e.listing, e.control, e.file]))

export const head = async (db) => (await db.one('SELECT hash FROM evidence ORDER BY id DESC LIMIT 1'))?.hash ?? START

export async function addEvidence(db, { request, site, at, kind, listing = null, control = null, file = null }) {
  const e = { request, site, at, kind, listing, control, file: file && fingerprint(file) }
  for (let tries = 0; ; tries++) {
    const prev = await head(db)
    try {
      return await db.run('INSERT INTO evidence (request, site, at, kind, listing, control, file, prev, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        e.request, e.site, e.at, e.kind, e.listing, e.control, e.file, prev, seal(prev, e))
    } catch (error) {
      // Another job added a row between the two statements, so link to that one instead
      if (tries >= 8 || !/UNIQUE/i.test(error.message)) throw error
    }
  }
}

// Finds the first row that was changed, removed or put in out of order. Compare "expected" with a head kept
// somewhere else (the daily log line has it), because someone who controls the whole database could rebuild it.
export async function broken(db, expected) {
  let prev = START
  for (const e of await db.all('SELECT * FROM evidence ORDER BY id')) {
    if (e.prev !== prev || e.hash !== seal(prev, e)) return `evidence ${e.id} was changed`
    prev = e.hash
  }
  return expected && expected !== prev ? 'the latest evidence does not match the saved copy' : null
}

export const checksFor = (db, key) => db.all("SELECT at, listing, control FROM evidence WHERE request = ? AND kind = 'check' ORDER BY id", key)
