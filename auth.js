// Accounts: a name and a password. Passwords are stored only as scrypt hashes;
// a sign-in hands the browser a random token, and only the token's hash is kept.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SESSION_DAYS = 180;

export const NAME_MIN = 2;
export const NAME_MAX = 20;
export const PASSWORD_MIN = 6;

/** Trimmed, single-spaced display name, or null when it breaks the rules. */
export function cleanName(raw) {
  const name = String(raw ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
  if (name.length < NAME_MIN || name.length > NAME_MAX) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(name)) return null;
  return name;
}

/** Names are unique regardless of case: "Tomáš" and "tomáš" are the same captain. */
export const nameKey = (name) => name.toLocaleLowerCase('sk');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [kind, saltHex, hashHex] = String(stored).split('$');
  if (kind !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

export const newId = (bytes = 9) => randomBytes(bytes).toString('base64url');
export const tokenHash = (token) => createHash('sha256').update(String(token)).digest('hex');

export function newSession(userId) {
  const token = randomBytes(32).toString('base64url');
  return { token, record: { hash: tokenHash(token), userId, createdAt: Date.now(), expiresAt: Date.now() + SESSION_DAYS * 864e5 } };
}

/** Failed sign-ins per IP and per name: at most 10 in 10 minutes. */
export class Throttle {
  constructor(limit = 10, windowMs = 10 * 60 * 1000) { this.limit = limit; this.windowMs = windowMs; this.hits = new Map(); }
  blocked(...keys) {
    const now = Date.now();
    return keys.some((k) => (this.hits.get(k) || []).filter((t) => now - t < this.windowMs).length >= this.limit);
  }
  fail(...keys) {
    const now = Date.now();
    for (const k of keys) this.hits.set(k, [...(this.hits.get(k) || []).filter((t) => now - t < this.windowMs), now]);
  }
  clear(...keys) { for (const k of keys) this.hits.delete(k); }
}
