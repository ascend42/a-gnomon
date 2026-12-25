/**
 * @symbol #app-link
 *
 * #app-link, the pending-revoke store (design §2.9 revoke order, step 2c; Aegis G1). A revoke ends in memory first; if
 * its `app.revoked` row cannot be written, the app ids and their reasons are saved here, so a stop does not revive the
 * grant. The file is <home>/app-pending-revokes.json, 0600 in a 0700 home, written atomically (temp file opened
 * O_EXCL, fsync, rename), the same pattern as trace/mode.ts and voice/input-choice-store.ts.
 *
 * A missing file reads as no pending revokes. An unreadable or malformed file reads as damaged, and its valid entries are
 * still honoured: the book reports `storeDamaged` so step 3 can say so. The file is not a secret; it only names revokes
 * that must still be written, so it can never add access.
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PendingRevoke, PendingRevokeStore } from './grants.js';

export const PENDING_REVOKES_FILE = 'app-pending-revokes.json';
export const PENDING_REVOKES_FORMAT = 'gnomon-app-pending-revokes:v1';

const APP_ID = /^app:[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const REASONS: readonly string[] = ['human', 'replaced', 'not-delivered'];
const O_NOFOLLOW: number = (fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export function pendingRevokesPath(home: string): string {
  return path.join(home, PENDING_REVOKES_FILE);
}

/** The file-backed store for one home. Pass it to AppGrantBook as `pending`. */
export function fileRevokeStore(home: string): PendingRevokeStore {
  const file = pendingRevokesPath(home);
  return {
    load(): { entries: PendingRevoke[]; damaged: boolean } {
      let text: string;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'ENOENT' ? { entries: [], damaged: false } : { entries: [], damaged: true };
      }
      let doc: unknown;
      try {
        doc = JSON.parse(text);
      } catch {
        return { entries: [], damaged: true };
      }
      if (!isObj(doc) || doc.format !== PENDING_REVOKES_FORMAT || !Array.isArray(doc.revokes)) return { entries: [], damaged: true };
      const entries: PendingRevoke[] = [];
      let damaged = doc.damaged === true;
      for (const e of doc.revokes) {
        if (isObj(e) && typeof e.appId === 'string' && APP_ID.test(e.appId) && typeof e.reason === 'string' && REASONS.includes(e.reason) && (e.by === null || typeof e.by === 'string')) {
          entries.push({ appId: e.appId, reason: e.reason as PendingRevoke['reason'], by: e.by as string | null });
        } else {
          damaged = true;
        }
      }
      return { entries, damaged };
    },
    save(entries: PendingRevoke[], damaged = false): void {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      const doc = { format: PENDING_REVOKES_FORMAT, revokes: entries.map((e) => ({ appId: e.appId, reason: e.reason, by: e.by })), ...(damaged ? { damaged: true } : {}) };
      const tmp = path.join(home, `.${PENDING_REVOKES_FILE}.${randomBytes(6).toString('hex')}.tmp`);
      const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW, 0o600);
      try {
        fs.writeFileSync(fd, `${JSON.stringify(doc, null, 2)}\n`);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      try {
        fs.chmodSync(tmp, 0o600);
        fs.renameSync(tmp, file);
      } catch (err) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
    },
  };
}
