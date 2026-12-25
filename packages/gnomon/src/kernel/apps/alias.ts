/**
 * @symbol #app-alias
 *
 * #app-link aliases (design §2.7, step 2d): the names an app learns for a session and for a project. An alias is
 * HMAC-SHA256 over the app's team, its identifier and the real id, with unambiguous (length-prefixed) fields, so
 * two apps never see the same alias for one session, and a restart or a re-pairing gives the same one. The key is
 * 32 random bytes in `<home>/keys/`, owner-only, created once, and no session can read it.
 *
 * The alias text is `s_` and 26 characters of lowercase Crockford base32 (APP_ALIAS_PATTERN) for a session, and `p_`
 * and 26 characters (APP_PROJECT_ALIAS_PATTERN) for a project. A project is domain-separated from a session by its kind field.
 *
 * Nothing here reads the session. Reverse lookup (alias to real id) is the view's job (view.ts), because only the
 * view knows which sessions an app may see.
 */
import { createHmac, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { APP_IDENTIFIER_PATTERN, APP_TEAM_PATTERN } from '@a-company/gnomon-contracts';
import { currentUid } from '../lifecycle/home.js';
import { ensureKeysDir } from '../identity/device-key.js';
import { isOwnerOnly, ownerOnlyWhat } from '../../platform/owner-only.js';

/** The alias key's file name inside `<home>/keys/`. */
export const APP_ALIAS_KEY_FILE = 'app-alias.key';
const KEY_BYTES = 32;
const DOMAIN = 'gnomon-app-alias:v1';
/** Crockford-style lowercase alphabet: exactly the characters of APP_ALIAS_PATTERN's class (32 of them). */
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const ALIAS_CHARS = 26;
const CACHE_MAX = 8192;

export class AppAliasKeyError extends Error {
  constructor(
    readonly reason: 'not-a-file' | 'owner' | 'mode' | 'size',
    message: string,
  ) {
    super(`#app-link: ${message}`);
    this.name = 'AppAliasKeyError';
  }
}

/** Read the alias key, creating it once (32 random bytes, 0600, inside the 0700 keys directory). Never logs the bytes. */
export function loadAppAliasKey(home: string): Buffer {
  const dir = ensureKeysDir(home);
  const file = path.join(dir, APP_ALIAS_KEY_FILE);
  if (!fs.existsSync(file)) {
    // Write a temp file at 0600, then link it into place: the key appears whole or not at all, and an existing key
    // is never replaced (EEXIST keeps the one already there).
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, randomBytes(KEY_BYTES), { mode: 0o600, flag: 'wx' });
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  return readKey(file);
}

function readKey(file: string): Buffer {
  const st = fs.lstatSync(file);
  if (!st.isFile()) throw new AppAliasKeyError('not-a-file', `${file} is not a regular file`);
  const uid = currentUid();
  if (uid !== null && st.uid !== uid) throw new AppAliasKeyError('owner', `${file} is owned by uid ${st.uid}, not ${uid}`);
  if (!isOwnerOnly(file, st, { strict: true })) throw new AppAliasKeyError('mode', `${file} ${ownerOnlyWhat(st)} is not owner-only`);
  const key = fs.readFileSync(file);
  if (key.length !== KEY_BYTES) throw new AppAliasKeyError('size', `${file} is not ${KEY_BYTES} bytes`);
  return key;
}

/** 26 characters of base32 from the first 130 bits of the digest, after the kind's prefix. */
function encode(digest: Buffer, prefix: 's_' | 'p_'): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const byte of digest) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < ALIAS_CHARS) {
      bits -= 5;
      out += ALPHABET[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
    if (out.length === ALIAS_CHARS) break;
  }
  return `${prefix}${out}`;
}

/**
 * The aliases one app sees. `team` and `identifier` are the app's identity (the same fields the grant names), so the
 * same session gets a different alias in each app.
 */
export class AppAliases {
  readonly #key: Buffer;
  readonly #team: string;
  readonly #identifier: string;
  readonly #cache = new Map<string, string>();

  constructor(key: Buffer, team: string, identifier: string) {
    if (key.length !== KEY_BYTES) throw new TypeError(`#app-link: the alias key must be ${KEY_BYTES} bytes`);
    if (!APP_TEAM_PATTERN.test(team)) throw new TypeError('#app-link: the team is not a signing team id');
    if (!APP_IDENTIFIER_PATTERN.test(identifier)) throw new TypeError('#app-link: the identifier is not a bundle identifier');
    this.#key = key;
    this.#team = team;
    this.#identifier = identifier;
  }

  /** The alias of one live or ended session (its hsid is the real id). Stable for this key, team and identifier. */
  sessionAlias(hsid: string): string {
    return this.#alias('session', hsid);
  }

  /** The alias of one project (its repo key is the real id): `p_` and 26 characters. */
  projectAlias(repoKey: string): string {
    return this.#alias('project', repoKey);
  }

  #alias(kind: 'session' | 'project', real: string): string {
    const memo = `${kind}\u0000${real}`;
    const hit = this.#cache.get(memo);
    if (hit !== undefined) return hit;
    const h = createHmac('sha256', this.#key);
    for (const part of [DOMAIN, kind, this.#team, this.#identifier, real]) {
      const bytes = Buffer.from(part, 'utf8');
      const len = Buffer.alloc(4);
      len.writeUInt32BE(bytes.length, 0);
      h.update(len);
      h.update(bytes);
    }
    const alias = encode(h.digest(), kind === 'project' ? 'p_' : 's_');
    if (this.#cache.size >= CACHE_MAX) this.#cache.clear();
    this.#cache.set(memo, alias);
    return alias;
  }
}
