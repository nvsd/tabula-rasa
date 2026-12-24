// Each person has their own key. Deleting the row that holds it makes every sealed value unreadable,
// including copies in database backups, as long as MASTER_KEY is kept somewhere else.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

function encrypt(key, data) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(Buffer.from(data)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

function decrypt(key, sealed) {
  const raw = Buffer.from(sealed, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()])
}

export const newKey = (master) => encrypt(master, randomBytes(32))
export const seal = (master, person, value) => value == null ? null : encrypt(decrypt(master, person.sealed_key), JSON.stringify(value))
export const open = (master, person, sealed) => sealed == null ? null : JSON.parse(decrypt(decrypt(master, person.sealed_key), sealed))

// For anything headed to a log: cuts addresses back to their host and blanks known details
export function scrub(text, secrets = []) {
  let out = String(text).split('\n')[0].replace(/(https?:\/\/[^\s/"'?#]+)[^\s"']*/g, '$1/…')
  for (const s of secrets.filter((x) => x && String(x).length > 1).map(String).sort((a, b) => b.length - a.length)) out = out.replaceAll(s, '[removed]')
  return out.slice(0, 300)
}
