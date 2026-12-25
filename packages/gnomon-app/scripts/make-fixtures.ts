/**
 * Writes fixtures/<situation>.json: one recorded sequence per situation in design section 5 (step 2b) and section 6.
 * Each step is a reply, a notification or an error in the protocol's own terms (src/kernel/apps/protocol.ts); the
 * replay encodes each one with the same encoders, so a fixture the encoders refuse is refused when it is written here.
 *
 *   npx tsx packages/gnomon-app/scripts/make-fixtures.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeError, encodeNotification, encodeResult } from '../../gnomon/src/kernel/apps/protocol.ts';
import type { ReplayFixture, ReplayFrame } from '../src/replay.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..', 'fixtures');
// The app's identity is the vectors' (the replay accepts exactly this key for this id).
const VECTORS = JSON.parse(readFileSync(path.resolve(HERE, '..', 'vectors', 'app-channel-v1.json'), 'utf8')) as {
  inputs: { appId: string; appPublicKey: string };
};
const APP_ID = VECTORS.inputs.appId;
const APP_PUBLIC_KEY = VECTORS.inputs.appPublicKey;
const WHEN = '2026-12-25T10:00:00.000Z';

const alias = (n: number): string => `s_${'0'.repeat(20)}${String(n).padStart(6, '0')}`;
const projectAlias = (n: number): string => `p_${'0'.repeat(20)}${String(n).padStart(6, '0')}`;

interface Session {
  alias: string;
  project: { alias: string; label?: string };
  agent: string;
  state: string;
  changedAt: string;
  title?: string;
  branch?: string;
}

function session(n: number, names = true, state = 'idle'): Session {
  const base: Session = { alias: alias(n), project: { alias: projectAlias(n % 3), ...(names ? { label: `project ${n % 3}` } : {}) }, agent: 'claude', state, changedAt: WHEN };
  return names ? { ...base, title: `session ${n}`, branch: 'feat/example' } : base;
}

const authed = (names: string[] = ['branch', 'project', 'title'], scopes: string[] = ['show', 'view']): ReplayFrame => ({
  reply: { method: 'auth', result: { appId: APP_ID, scopes, names, limits: { batchMs: 250, showPerMinute: 6, maxSessions: 256 }, gnomonVersion: '8.3.0' } },
});
const snapshot = (sessions: Session[], rev = 1): ReplayFrame => ({ reply: { method: 'view', result: { rev, at: WHEN, truncated: false, sessions } } });
const changed = (base: number, rev: number, set: Session[], gone: string[] = []): ReplayFrame => ({
  notify: { method: 'view.changed', params: { base, rev, truncated: false, set, gone } },
});

function fixture(name: string, description: string, frames: ReplayFrame[], after: ReplayFixture['after'] = 'keep', handshake: ReplayFixture['handshake'] = 'auth'): { name: string; fixture: ReplayFixture } {
  return {
    name,
    fixture: { situation: name, description, handshake, appId: APP_ID, appPublicKey: APP_PUBLIC_KEY, frames, after },
  };
}

const situations = [
  fixture(
    'pairing',
    'A new app is paired: the waiting result, then paired. The app then connects again with auth (see reconnect).',
    [{ reply: { method: 'pair', result: { state: 'waiting' } } }, { notify: { method: 'paired', params: { appId: APP_ID } } }],
    'close',
    'pair',
  ),
  fixture('reconnect', 'A paired app signs in with auth, gets the grant, then asks for the view.', [authed(), snapshot([session(1), session(2)])]),
  fixture(
    'ten-sessions-changing',
    'Ten sessions, then changes arrive in order on the same connection.',
    [
      authed(),
      snapshot(Array.from({ length: 10 }, (_, i) => session(i + 1))),
      changed(1, 2, [session(3, true, 'working')]),
      changed(2, 3, [session(4, true, 'waiting')]),
      changed(3, 4, [], [alias(5)]),
    ],
  ),
  fixture(
    'names-off',
    'Names turned off: sessions carry no title, branch or label. Missing, not blank.',
    [authed([], ['view']), snapshot([session(1, false), session(2, false, 'ended')])],
  ),
  fixture('show-and-refusals', 'A show answered as shown, then each refusal the contract names.', [
    authed(),
    { reply: { method: 'show', result: { shown: true } } },
    { error: { code: 'NOT_FOUND', reason: 'not-found', next: 'none' }, to: 'next' },
    { error: { code: 'FORBIDDEN', reason: 'not-allowed', next: 'none' }, to: 'next' },
    { error: { code: 'FORBIDDEN', reason: 'in-use', next: 'none' }, to: 'next' },
    { error: { code: 'RATE_LIMITED', reason: 'rate-limited', next: 'retry', retryAfterMs: 4000 }, to: 'next' },
    { error: { code: 'FORBIDDEN', reason: 'password-open', next: 'none' }, to: 'next' },
    { error: { code: 'UNAVAILABLE', reason: 'no-window', next: 'retry' }, to: 'next' },
  ]),
  fixture('stop', 'Gnomon stops: bye with stopping, then the connection closes.', [authed(), snapshot([session(1)]), { notify: { method: 'bye', params: { why: 'stopping' } } }], 'close'),
  fixture(
    'paused',
    'Turned off in Gnomon: the pairing stands. The app gets its view, then bye paused, then the connection closes. It keeps its key and id, says "Turned off in Gnomon", never asks to pair, and retries slowly.',
    [authed(), snapshot([session(1)]), { notify: { method: 'bye', params: { why: 'paused' } } }],
    'close',
  ),
  fixture(
    'reconnect-after-paused',
    'The person turns apps back on in Gnomon: the same app signs in again with auth, with the id and pin it kept, and gets its view.',
    [authed(), snapshot([session(1), session(2)])],
  ),
  fixture('restart', 'Gnomon restarts: bye with restarting.', [authed(), snapshot([session(1)]), { notify: { method: 'bye', params: { why: 'restarting' } } }], 'close'),
  fixture('crash', 'Gnomon crashes or a relay cuts in: the connection ends with no bye.', [authed(), snapshot([session(1)])], 'crash'),
  fixture(
    'revoked',
    'Disconnected in Gnomon: bye revoked, then not-paired on the next sign-in.',
    [authed(), { notify: { method: 'bye', params: { why: 'revoked' } } }, { notify: { method: 'not-paired', params: {} } }],
    'close',
  ),
  fixture(
    'expired',
    'The grant expired: bye expired, then not-paired.',
    [authed(), { notify: { method: 'bye', params: { why: 'expired' } } }, { notify: { method: 'not-paired', params: {} } }],
    'close',
  ),
  fixture(
    'version-mismatch',
    'The app speaks another protocol: a plain error in place of the hello result, naming what Gnomon speaks.',
    [{ error: { code: 'UNSUPPORTED', reason: 'no-shared-protocol', next: 'update-app', protocols: ['gnomon-app:v1'] }, to: 'hello' }],
    'close',
  ),
  fixture(
    'missed-change',
    'A change arrives against a base the app does not hold: the app asks again, and Gnomon answers with a reset and a snapshot.',
    [authed(), snapshot([session(1)], 1), changed(7, 8, [session(2)]), { notify: { method: 'view.reset', params: {} } }, snapshot([session(1), session(2)], 8)],
  ),
];

mkdirSync(OUT, { recursive: true });
let problems = 0;
for (const { name, fixture: f } of situations) {
  f.frames.forEach((frame, i) => {
    try {
      if ('reply' in frame) encodeResult(1, frame.reply.method as never, frame.reply.result);
      else if ('notify' in frame) encodeNotification(frame.notify.method, frame.notify.params);
      else encodeError(1, frame.error);
    } catch (err) {
      problems += 1;
      process.stderr.write(`${name} frames[${i}]: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  });
  writeFileSync(path.join(OUT, `${name}.json`), `${JSON.stringify(f, null, 2)}\n`);
}
if (problems > 0) {
  process.stderr.write(`${problems} problem(s): the fixtures do not encode\n`);
  process.exit(1);
}
process.stdout.write(`wrote ${situations.length} fixtures to ${OUT}\n`);
