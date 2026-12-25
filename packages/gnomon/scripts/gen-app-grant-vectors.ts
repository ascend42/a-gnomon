// app key build design (section 1.3, 5 "Helper (2a)"): regenerate the shared gnomon-app-grant:v1 vectors from the TS mirror
// (node >= 23 strips the types). The Swift helper tests (darwin Tests AppIdentityTests) and the kernel tests read the same file:
//   node --no-warnings scripts/gen-app-grant-vectors.ts ../gnomon-helper/test-vectors/app-grant-vectors.json
import { writeFileSync } from 'node:fs';
import { canonicalJson } from '@a-company/gnomon-contracts';
import { appGrantRowRefusal, appGrantRowShown, checkDecisionBatch, clickApproveMessage, clickDecisionRefusal, decisionRowV2, intentOf, BatchRefusal } from '../src/kernel/identity/decision-batch.ts';

const CARD = 'card:01HZZZZZZZZZZZZZZZZZZZZZZZ';
const APP = 'app:01J0000000000000000000000A';
const LOG = 'log:01J0000000000000000000000A';
const ME = 'p:abcdefgh/matt';
const T = '2026-12-25T12:00:00.000Z';
const UNTIL = '2027-01-31T00:00:00.000Z';
/** a P-256 X9.63 key: 0x04 + 64 bytes (base64, 88 characters) */
const PK = Buffer.from([0x04, ...new Array(64).fill(0x2a)]).toString('base64');

type R = Record<string, unknown>;
const grant = (o: R = {}): R => {
  const r: R = {
    schemaVersion: 'gnomon-app-grant:v1',
    appId: APP,
    publicKey: PK,
    binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'developer-id' },
    transport: 'local',
    scopes: ['show', 'view'],
    names: ['branch', 'project', 'title'],
    until: UNTIL,
    cardId: CARD,
    createdAt: T,
    logId: LOG,
  };
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined) delete r[k];
    else r[k] = v;
  }
  return r;
};
const decisionCard = (decision: string, rows: R[], shown: R[] = rows) => {
  const intent = canonicalJson(shown.map((r) => intentOf(r)));
  const dec = decisionRowV2({ cardId: CARD, cardKind: 'app-pair', decision, contentHash: 'sha256:' + 'a'.repeat(64), approver: ME, rootRows: shown.map((r) => intentOf(r)) });
  return { dec, intent: Buffer.from(intent, 'utf8'), rows: rows };
};
const rowMsg = (r: R): Buffer => Buffer.from(`gnomon:row-sig:v1\n${canonicalJson(r)}`, 'utf8');
const approveMsg = (decision: string, hash: string): Buffer => Buffer.from(`gnomon:approve:v1\n${CARD}\n${decision}\n${hash}\n${ME}`, 'utf8');
const presenceMsg = Buffer.from('gnomon:presence:v1\napp.pair\nsha256:00\nconn:01HZZZZZZZZZZZZZZZZZZZZZZA\nchallenge', 'utf8');

const rowCases: Array<{ name: string; row: R; why: string | null }> = [];
const addRow = (name: string, row: R) => rowCases.push({ name, row, why: appGrantRowRefusal(row) });
addRow('the view-and-show grant with every name', grant());
addRow('view only, no names, no expiry', grant({ scopes: ['view'], names: [], until: null }));
addRow('one name', grant({ names: ['project'] }));
addRow('an extra field', grant({ extra: 1 }));
addRow('an unknown schema', grant({ schemaVersion: 'gnomon-app-grant:v2' }));
addRow('a bad app id', grant({ appId: 'app:0000' }));
addRow('an app id with a lowercase character', grant({ appId: 'app:01j0000000000000000000000A' }));
addRow('a key of 64 bytes', grant({ publicKey: Buffer.from([0x04, ...new Array(63).fill(1)]).toString('base64') }));
addRow('a key that does not start 0x04', grant({ publicKey: Buffer.from([0x05, ...new Array(64).fill(0x2a)]).toString('base64') }));
addRow('a key with a non-canonical base64 tail', grant({ publicKey: PK.slice(0, 87) + 'B' }));
addRow('a binding with an extra key', grant({ binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'developer-id', team: 'X' } }));
addRow('a binding of another kind', grant({ binding: { kind: 'hardware-key', teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'developer-id' } }));
addRow('a team that is not ten characters', grant({ binding: { kind: 'code-signature', teamId: 'ABCDE1234', identifier: 'com.example.app', profile: 'developer-id' } }));
addRow('a lowercase team', grant({ binding: { kind: 'code-signature', teamId: 'abcde12345', identifier: 'com.example.app', profile: 'developer-id' } }));
addRow('an identifier with a space', grant({ binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example app', profile: 'developer-id' } }));
addRow('an identifier with an underscore', grant({ binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example_app', profile: 'developer-id' } }));
addRow('a profile that is neither', grant({ binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'debug' } }));
addRow('a development profile', grant({ binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'development' } }));
addRow('transport bridge', grant({ transport: 'bridge' }));
addRow('scopes show alone', grant({ scopes: ['show'] }));
addRow('scopes out of order', grant({ scopes: ['view', 'show'] }));
addRow('names out of order', grant({ names: ['title', 'branch'] }));
addRow('a name repeated', grant({ names: ['branch', 'branch'] }));
addRow('an unknown name', grant({ names: ['branch', 'secret'] }));
addRow('a date without zone', grant({ until: '2027-01-31T00:00:00' }));
addRow('an empty card id', grant({ cardId: '' }));
addRow('a log that is not a log id', grant({ logId: 'log:short' }));
// Aegis N4: a ULID's first character is 0 to 7 (the helper refuses 8 to Z for an app grant row, and the kernel now does too)
addRow('a log id whose first character is 8', grant({ logId: 'log:8' + '0'.repeat(24) + 'A' }));
addRow('a missing log id', grant({ logId: undefined }));

const shownCases: Array<{ name: string; row: R; line: string | null }> = [];
for (const [name, row] of [
  ['with every name, show, expiry', grant()],
  ['view only, names none, until revoked', grant({ scopes: ['view'], names: [], until: null })],
  ['partial names', grant({ names: ['branch', 'project'] })],
  ['development build', grant({ binding: { kind: 'code-signature', teamId: 'ABCDE12345', identifier: 'com.example.app', profile: 'development' } })],
] as const) shownCases.push({ name, row, line: appGrantRowShown(row) });

// batches: the decision row (gnomon-root-decision:v2) over the rows the card showed, then the signed rows
const batchCases: Array<{ name: string; approvals: string[]; root: string[]; intent: string; expect: { ok: true; line: string } | { ok: false; code: string; why?: string } }> = [];
const addBatch = (name: string, decision: string, rows: R[], o: { shown?: R[]; approvals?: Buffer[]; rootMsgs?: Buffer[]; intentText?: string } = {}) => {
  const card = decisionCard(decision, rows, o.shown ?? rows);
  const dec = { ...card.dec } as R;
  const intent = o.intentText !== undefined ? Buffer.from(o.intentText, 'utf8') : card.intent;
  const root = o.rootMsgs ?? [rowMsg(dec), ...rows.map(rowMsg)];
  const approvals = o.approvals ?? [approveMsg(decision, 'sha256:' + 'a'.repeat(64)), presenceMsg];
  let expect: { ok: true; line: string } | { ok: false; code: string; why?: string };
  try {
    expect = { ok: true, line: checkDecisionBatch(approvals, root, intent).line };
  } catch (e) {
    if (e instanceof BatchRefusal) expect = { ok: false, code: e.code, why: e.why };
    else expect = { ok: false, code: 'bad-request', why: String(e) };
  }
  batchCases.push({ name, approvals: approvals.map((b) => b.toString('base64')), root: root.map((b) => b.toString('base64')), intent: intent.toString('base64'), expect });
};
addBatch('one grant after the presence', 'approve', [grant()]);
addBatch('one grant, view only', 'approve', [grant({ scopes: ['view'], names: [], until: null })]);
addBatch('a second grant row', 'approve', [grant(), grant({ cardId: CARD, names: ['branch'] })]);
addBatch('a trust row beside the grant', 'approve', [{ schemaVersion: 'grantRow:v1', kind: 'grant.trust', createdAt: T, manifestHash: 'sha256:' + 'c'.repeat(64), tier: 'community', cardId: CARD }, grant()]);
addBatch('a grant row the card did not show', 'approve', [grant()], { shown: [grant({ names: ['branch'] })] });
addBatch('a grant of another card', 'approve', [grant({ cardId: 'card:01HZZZZZZZZZZZZZZZZZZZZZZY' })]);
addBatch('no grant row at all', 'approve', []);
addBatch('a grant with an unknown field', 'approve', [grant({ scopes: ['view'], extra: true })]);
addBatch('an approval that names another decision', 'reject', [grant()], { approvals: [approveMsg('approve', 'sha256:' + 'a'.repeat(64)), presenceMsg] });
addBatch('a voice-arm approval is refused before any prompt', 'approve', [grant()], { approvals: [Buffer.from(`gnomon:approve-voice:v1\n${CARD}`, 'utf8')] });

// H3 (Aegis): a click never approves a root card. app-pair is a root kind: a click on it is refused, in both languages
const clickCases = ['app-pair', 'permission', 'grant', 'voice-share'].map((kind) => {
  const msg = clickApproveMessage({ cardId: CARD, cardKind: kind, cardClass: 'reversible', decision: 'approve', contentHash: 'sha256:' + 'a'.repeat(64), approver: ME });
  return { name: `a click on a ${kind} card`, approve: msg.toString('base64'), refused: clickDecisionRefusal(msg) };
});

const doc = {
  clickCases,
  schema: 'gnomon-app-grant-vectors:v1',
  note: 'Generated by packages/gnomon/scripts/gen-app-grant-vectors.ts from the TS mirror (decision-batch.ts). The helper tests (packages/gnomon-helper/darwin Tests AppIdentityTests) and the kernel tests read this file byte for byte: a changed text is a changed rule on both sides.',
  rowCases,
  shownCases,
  batchCases,
};
const out = process.argv[2];
if (out) writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
else process.stdout.write(`${JSON.stringify(doc, null, 2)}\n`);
