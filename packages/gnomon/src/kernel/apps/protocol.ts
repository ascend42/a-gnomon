/**
 * @symbol #app-protocol
 *
 * #app-protocol (design 2.1 and 2.2; contracts APP_PROTOCOL_DESCRIPTOR.transport): the messages of gnomon-app:v1 as
 * JSON-RPC 2.0 objects, one per line. Every line, before and inside encryption, is one such object; the plain handshake
 * lines carry `"rpc": "gnomon-app:v1"` the way the kernel's own socket tags its frames (socket/rpc.ts). Inside an
 * encrypted frame the same JSON is sealed, so a frame's text parses with the same functions.
 *
 *   - Requests from the app: hello (plain, step 1), auth or pair (plain, step 3), then view and show (encrypted).
 *   - Results from Gnomon answer a request with its id: hello (plain, step 2), auth and pair (encrypted, step 4), view
 *     and show (encrypted).
 *   - Notifications from Gnomon carry no id: paired, pair.ended, view.changed, view.reset, bye and not-paired.
 *   - Errors answer a request (or carry a null id): plain before step 4, encrypted after.
 *
 * Strict toward Gnomon: `parseRequest` (the kernel reads an app's line) refuses unknown keys, unknown methods, a wrong
 * tag, a bad value and a line over 16 KiB. The encoders refuse what they are not allowed to write, so the kernel cannot
 * send an unclosed object. The app side is tolerant: `parseFromGnomon` ignores extra fields and checks only the fields
 * it reads. Pure: no sockets, no clock, no logging. The package @a-company/gnomon-app bundles this file.
 *
 * Names chosen here (the contracts name the payloads, not the method names): the request methods are the design's
 * hello, auth, pair, view and show; the notifications are paired, pair.ended, view.changed, view.reset, bye and
 * not-paired (lower-case, dotted, as the design writes them); the error code is -32000 (JSON-RPC's server range), with
 * the closed name of the contract's error code in `message` and `data.code`.
 */
import {
  APP_ALIAS_PATTERN,
  APP_AUTH_LIMIT_KEYS,
  APP_BYE_WHYS,
  APP_ERROR_CODES,
  APP_ERROR_NEXT,
  APP_ID_PATTERN,
  APP_LINE_LIMITS,
  APP_MESSAGES,
  APP_PAIR_ENDED_WHYS,
  APP_PAIR_MODES,
  APP_PROTOCOL,
  APP_PROTOCOL_REASONS,
  APP_REFUSAL_REASONS,
  APP_SESSION_FIELDS,
  APP_SHOW_REFUSALS,
  isCanonicalAppBase64,
} from '@a-company/gnomon-contracts';

/** The tag every line carries (`"rpc"`), and the protocol name. */
export const APP_RPC_TAG = APP_PROTOCOL;
/** JSON-RPC's code for a server-side error; the contract's named code rides in `message` and `data.code`. */
export const APP_RPC_ERROR_CODE = -32000;

export const APP_REQUEST_METHODS = ['hello', 'auth', 'pair', 'view', 'show'] as const;
export const APP_NOTIFICATION_METHODS = ['paired', 'pair.ended', 'view.changed', 'view.reset', 'bye', 'not-paired'] as const;
export type AppRequestMethod = (typeof APP_REQUEST_METHODS)[number];
export type AppNotificationMethod = (typeof APP_NOTIFICATION_METHODS)[number];

/** Why a line was refused. */
export type AppProtocolReason = 'too-long' | 'bad-json' | 'bad-envelope' | 'bad-tag' | 'unknown-method' | 'bad-params' | 'bad-result' | 'bad-notification' | 'bad-error';

export class AppProtocolError extends Error {
  readonly reason: AppProtocolReason;
  constructor(reason: AppProtocolReason) {
    super(`gnomon-app protocol refused: ${reason}`);
    this.name = 'AppProtocolError';
    this.reason = reason;
  }
}

export type AppId = string | number;

/** The contract's closed error codes and next steps, written out so the declarations need no contract import. */
export type AppErrorCode = 'BAD_REQUEST' | 'UNSUPPORTED' | 'AUTH' | 'FORBIDDEN' | 'NOT_FOUND' | 'RATE_LIMITED' | 'UNAVAILABLE';
export type AppErrorNext = 'retry' | 'pair' | 'update-app' | 'update-gnomon' | 'none';

/** The error a request or a connection gets. `reason`, `next` and the optional fields are the contract's. */
export interface AppErrorData {
  readonly code: AppErrorCode;
  readonly reason: string;
  readonly next: AppErrorNext;
  readonly retryAfterMs?: number;
  readonly protocols?: readonly string[];
}

export type AppMessage = Record<string, unknown>;

/** A line parsed from the app (Gnomon's side). */
export interface AppRequest {
  readonly id: AppId;
  readonly method: AppRequestMethod;
  readonly params: AppMessage;
}

/** A line parsed from Gnomon (the app's side). */
export type AppFromGnomon =
  | { readonly kind: 'result'; readonly id: AppId; readonly result: AppMessage }
  | { readonly kind: 'error'; readonly id: AppId | null; readonly error: AppErrorData }
  | { readonly kind: 'notification'; readonly method: AppNotificationMethod; readonly params: AppMessage };

/* ── the closed key lists, from the contracts ─────────────────────────────────────────────────────────────────── */

const REQUEST_PARAMS: Readonly<Record<AppRequestMethod, readonly string[]>> = {
  hello: APP_MESSAGES.hello.fields,
  auth: APP_MESSAGES.authStep.fields,
  pair: APP_MESSAGES.pairStep.fields,
  view: APP_MESSAGES.view.fields,
  show: APP_MESSAGES.show.fields,
};

/** A result's keys, by the request it answers. `auth` answers with the grant (authed), `pair` with waiting. */
const RESULT_KEYS: Readonly<Record<AppRequestMethod, readonly string[]>> = {
  hello: APP_MESSAGES.result.fields,
  auth: APP_MESSAGES.authed.fields,
  pair: APP_MESSAGES.waiting.fields,
  view: APP_MESSAGES.viewSnapshot.fields,
  show: APP_MESSAGES.showed.fields,
};

const NOTIFICATION_KEYS: Readonly<Record<AppNotificationMethod, readonly string[]>> = {
  paired: APP_MESSAGES.paired.fields,
  'pair.ended': APP_MESSAGES.pairEnded.fields,
  'view.changed': APP_MESSAGES.viewChanged.fields,
  'view.reset': APP_MESSAGES.viewReset.fields,
  bye: APP_MESSAGES.bye.fields,
  'not-paired': APP_MESSAGES.notPaired.fields,
};

const ERROR_OPTIONAL: readonly string[] = Object.keys(APP_MESSAGES.error.optionalFields);
const ERROR_REASONS: readonly string[] = [...new Set([...APP_PROTOCOL_REASONS, ...APP_SHOW_REFUSALS, ...APP_REFUSAL_REASONS])];
const SESSION_OPTIONAL: readonly string[] = APP_SESSION_FIELDS.optional;

/* ── small checks ─────────────────────────────────────────────────────────────────────────────────────────────── */

function bad(reason: AppProtocolReason): never {
  throw new AppProtocolError(reason);
}

function plain(v: unknown, reason: AppProtocolReason): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) bad(reason);
  return v as Record<string, unknown>;
}

/** Exactly the required keys plus any of the optional ones. */
function closedKeys(o: Record<string, unknown>, required: readonly string[], optional: readonly string[], reason: AppProtocolReason): void {
  for (const k of required) if (!(k in o)) bad(reason);
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) bad(reason);
}

function text(v: unknown, reason: AppProtocolReason, max = 4096): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) bad(reason);
  return v;
}

function canonicalB64(v: unknown, reason: AppProtocolReason): string {
  if (!isCanonicalAppBase64(v)) bad(reason);
  return v;
}

function oneOf<T extends string>(v: unknown, values: readonly T[], reason: AppProtocolReason): T {
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) bad(reason);
  return v as T;
}

function nonNegInt(v: unknown, reason: AppProtocolReason): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) bad(reason);
  return v;
}

function boolean(v: unknown, reason: AppProtocolReason): boolean {
  if (typeof v !== 'boolean') bad(reason);
  return v;
}

function array(v: unknown, max: number, reason: AppProtocolReason): unknown[] {
  if (!Array.isArray(v) || v.length > max) bad(reason);
  return v;
}

function alias(v: unknown, reason: AppProtocolReason): string {
  if (typeof v !== 'string' || !APP_ALIAS_PATTERN.test(v)) bad(reason);
  return v;
}

function appId(v: unknown, reason: AppProtocolReason): string {
  if (typeof v !== 'string' || !APP_ID_PATTERN.test(v)) bad(reason);
  return v;
}

/** One session of the view: the required and optional fields of the contracts, and closed keys. */
function session(v: unknown, reason: AppProtocolReason): void {
  const s = plain(v, reason);
  closedKeys(s, APP_SESSION_FIELDS.required, SESSION_OPTIONAL, reason);
  alias(s.alias, reason);
  const project = plain(s.project, reason);
  closedKeys(project, APP_SESSION_FIELDS.projectFields.filter((k) => k !== 'label'), ['label'], reason);
  text(project.alias, reason, 64);
  if ('label' in project) text(project.label, reason, APP_SESSION_FIELDS.labelMax);
  text(s.agent, reason, 32);
  oneOf(s.state, APP_SESSION_FIELDS.states, reason);
  text(s.changedAt, reason, 64);
  if ('title' in s) text(s.title, reason, 4096);
  if ('branch' in s) text(s.branch, reason, 4096);
}

/** The payload check for one named key set. Each value rule is applied where the contracts name it. */
function checkValue(method: string, key: string, v: unknown, reason: AppProtocolReason): void {
  switch (key) {
    case 'protocols':
      array(v, 8, reason).forEach((p) => text(p, reason, 64));
      return;
    case 'mode':
      oneOf(v, APP_PAIR_MODES, reason);
      return;
    case 'commit':
    case 'clientEphemeral':
    case 'serverEphemeral':
    case 'sig':
    case 'serverSig':
    case 'publicKey':
      canonicalB64(v, reason);
      return;
    case 'appId':
      appId(v, reason);
      return;
    case 'alias':
      alias(v, reason);
      return;
    case 'protocol':
      if (v !== APP_PROTOCOL) bad(reason);
      return;
    case 'serverKeyId':
      text(v, reason, 128);
      return;
    case 'server':
      plain(v, reason);
      return;
    case 'why':
      oneOf(v, method === 'pair.ended' ? APP_PAIR_ENDED_WHYS : APP_BYE_WHYS, reason);
      return;
    case 'state':
      if (v !== 'waiting') bad(reason);
      return;
    case 'shown':
      if (v !== true) bad(reason);
      return;
    case 'scopes':
      array(v, 2, reason).forEach((s) => oneOf(s, ['view', 'show'], reason));
      return;
    case 'names':
      array(v, 3, reason).forEach((n) => oneOf(n, ['branch', 'project', 'title'], reason));
      return;
    case 'limits': {
      const limits = plain(v, reason);
      closedKeys(limits, APP_AUTH_LIMIT_KEYS, [], reason);
      for (const k of APP_AUTH_LIMIT_KEYS) nonNegInt(limits[k], reason);
      return;
    }
    case 'gnomonVersion':
      text(v, reason, 64);
      return;
    case 'rev':
    case 'base':
      nonNegInt(v, reason);
      return;
    case 'at':
      text(v, reason, 64);
      return;
    case 'truncated':
      boolean(v, reason);
      return;
    case 'sessions':
    case 'set':
      array(v, 4096, reason).forEach((s) => session(s, reason));
      return;
    case 'gone':
      array(v, 4096, reason).forEach((a) => alias(a, reason));
      return;
    default:
      bad(reason);
  }
}

function checkPayload(keys: readonly string[], payload: Record<string, unknown>, method: string, reason: AppProtocolReason): void {
  closedKeys(payload, keys, [], reason);
  for (const k of keys) checkValue(method, k, payload[k], reason);
}

/* ── the lines ─────────────────────────────────────────────────────────────────────────────────────────────────── */

function encodeLine(envelope: AppMessage, limit: number): string {
  const line = JSON.stringify(envelope);
  if (Buffer.byteLength(line, 'utf8') > limit) bad('too-long');
  return line;
}

function parseLine(line: string, limit: number): Record<string, unknown> {
  if (Buffer.byteLength(line, 'utf8') > limit) bad('too-long');
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return bad('bad-json');
  }
  return plain(value, 'bad-envelope');
}

function checkEnvelopeTag(o: Record<string, unknown>, reason: AppProtocolReason): void {
  if (o.jsonrpc !== '2.0') bad(reason);
  if (o.rpc !== APP_RPC_TAG) bad('bad-tag');
}

function checkId(v: unknown, reason: AppProtocolReason): AppId {
  if (typeof v === 'string' && v.length > 0 && v.length <= 64) return v;
  if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
  return bad(reason);
}

function errorData(v: unknown, reason: AppProtocolReason, strict: boolean): AppErrorData {
  const e = plain(v, reason);
  if (strict) closedKeys(e, ['code', 'reason', 'next'], ERROR_OPTIONAL, reason);
  oneOf(e.code, APP_ERROR_CODES, reason);
  text(e.reason, reason, 64);
  oneOf(e.next, APP_ERROR_NEXT, reason);
  if (strict && !ERROR_REASONS.includes(e.reason as string)) bad(reason);
  if ('retryAfterMs' in e) nonNegInt(e.retryAfterMs, reason);
  if ('protocols' in e) array(e.protocols, 8, reason).forEach((p) => text(p, reason, 64));
  return e as unknown as AppErrorData;
}

/* ── the encoders (both sides write only what they are allowed to) ────────────────────────────────────────────── */

/** The app's request, as one line (the app writes these; the kernel never does). Closed keys and the 16 KiB limit. */
export function encodeRequest(id: AppId, method: AppRequestMethod, params: AppMessage): string {
  checkId(id, 'bad-envelope');
  checkPayload(REQUEST_PARAMS[method], params, method, 'bad-params');
  return encodeLine({ jsonrpc: '2.0', rpc: APP_RPC_TAG, id, method, params }, APP_LINE_LIMITS.toGnomon);
}

/** Gnomon's result for a request it answered, as one line. The result's keys are closed by the request's method. */
export function encodeResult(id: AppId, method: AppRequestMethod, result: AppMessage): string {
  checkId(id, 'bad-envelope');
  checkPayload(RESULT_KEYS[method], result, method, 'bad-result');
  return encodeLine({ jsonrpc: '2.0', rpc: APP_RPC_TAG, id, result }, APP_LINE_LIMITS.toApp);
}

/** Gnomon's error, as one line. Plain before step 4; encrypted after it. The id is null for a line with no request. */
export function encodeError(id: AppId | null, error: AppErrorData): string {
  if (id !== null) checkId(id, 'bad-envelope');
  const data = errorData(error, 'bad-error', true);
  return encodeLine({ jsonrpc: '2.0', rpc: APP_RPC_TAG, id, error: { code: APP_RPC_ERROR_CODE, message: data.code, data } }, APP_LINE_LIMITS.toApp);
}

/** Gnomon's notification (no id), as one line. Encrypted after step 4. */
export function encodeNotification(method: AppNotificationMethod, params: AppMessage): string {
  checkPayload(NOTIFICATION_KEYS[method], params, method, 'bad-notification');
  return encodeLine({ jsonrpc: '2.0', rpc: APP_RPC_TAG, method, params }, APP_LINE_LIMITS.toApp);
}

/* ── the decoders ──────────────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Gnomon's reading of an app's line. Strict: closed envelope keys, a known method, the method's closed params and the
 * 16 KiB limit. A `hello` or `auth` or `pair` from here is the handshake's own request; `view` and `show` are inside
 * an encrypted frame.
 */
export function parseRequest(line: string): AppRequest {
  const o = parseLine(line, APP_LINE_LIMITS.toGnomon);
  closedKeys(o, ['jsonrpc', 'rpc', 'id', 'method', 'params'], [], 'bad-envelope');
  checkEnvelopeTag(o, 'bad-envelope');
  const id = checkId(o.id, 'bad-envelope');
  const method = oneOf(o.method, APP_REQUEST_METHODS, 'unknown-method');
  const params = plain(o.params, 'bad-params');
  checkPayload(REQUEST_PARAMS[method], params, method, 'bad-params');
  return { id, method, params };
}

/**
 * The app's reading of a Gnomon line. Tolerant: extra fields are ignored. Checked here: the envelope (closed keys, the
 * JSON-RPC version and the tag), an error's shape and code, a result's id and that its result is an object, and a
 * notification's method with every key its closed list names (NOTIFICATION_KEYS). Not checked here: the keys of a result
 * (the app checks the ones it reads, see requiredResultKeys). Returns a result, an error, or a notification.
 */
export function parseFromGnomon(line: string): AppFromGnomon {
  const o = parseLine(line, APP_LINE_LIMITS.toApp);
  checkEnvelopeTag(o, 'bad-envelope');
  // exactly one of the three, a null included: a line that is two things at once is neither (vectors/envelope-shapes.json)
  if (['result', 'error', 'method'].filter((k) => Object.hasOwn(o, k)).length !== 1) bad('bad-envelope');
  if ('method' in o) {
    const method = oneOf(o.method, APP_NOTIFICATION_METHODS, 'unknown-method');
    const params = plain(o.params, 'bad-notification');
    for (const k of NOTIFICATION_KEYS[method]) if (!(k in params)) bad('bad-notification');
    return { kind: 'notification', method, params };
  }
  if ('error' in o) {
    const id = o.id === null ? null : checkId(o.id, 'bad-error');
    const envelope = plain(o.error, 'bad-error');
    return { kind: 'error', id, error: errorData(envelope.data, 'bad-error', false) };
  }
  const id = checkId(o.id, 'bad-result');
  const result = plain(o.result, 'bad-result');
  return { kind: 'result', id, result };
}

/** The result keys an app checks for a request it sent (tolerant: the app reads the required ones). */
export function requiredResultKeys(method: AppRequestMethod): readonly string[] {
  return RESULT_KEYS[method];
}

/** The keys of a request's params, closed: what an app writes for each method. */
export function requestParamKeys(method: AppRequestMethod): readonly string[] {
  return REQUEST_PARAMS[method];
}

/** The keys a notification carries, closed. */
export function notificationKeys(method: AppNotificationMethod): readonly string[] {
  return NOTIFICATION_KEYS[method];
}
