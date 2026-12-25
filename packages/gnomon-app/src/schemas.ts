/**
 * The JSON Schemas of gnomon-app:v1's messages, generated from the contracts (app.ts) at build time. Nothing here is a
 * hand copy of a closed list: each enum, field set, pattern and limit is read from the contract constants.
 *
 * Wire form: the handshake's plain messages (hello, result, the two steps) are single JSON objects before step 4. From
 * step 4 each message is a payload inside an encrypted frame. The socket owns the envelope; a fixture names a message by
 * its APP_MESSAGES key, and its `payload` is checked against the schema here.
 *
 * Two keywords the contract needs and JSON Schema does not have, read by validate.ts:
 *   - `x-canonical-base64`: the text is standard base64 that decodes and encodes back to itself (R5). With
 *     `x-base64-bytes`, it also decodes to exactly that many bytes (a commit is 32, an ephemeral key 65, a server signature
 *     64). Every fixed length also keeps a standard `pattern` (its length and padding), so a validator that ignores the x-
 *     keywords still checks the length.
 *   - `x-open-enum`: the listed values are known, and any other string is allowed (an agent the app does not know).
 */
import {
  APP_ALIAS_PATTERN,
  APP_ERROR_CODES,
  APP_ERROR_NEXT,
  APP_BYE_WHYS,
  APP_PAIR_ENDED_WHYS,
  APP_PAIR_MODES,
  APP_PROJECT_ALIAS_PATTERN,
  APP_PROTOCOL,
  APP_PROTOCOL_NAME_PATTERN,
  APP_PROTOCOL_REASONS,
  APP_REFUSAL_REASONS,
  APP_SERVER_KEY_ID_PREFIX,
  APP_SESSION_FIELDS,
  APP_SHOW_REFUSALS,
  APP_ID_PATTERN,
  APP_GRANT_SCOPES,
  APP_NAMES,
  APP_AUTH_LIMIT_KEYS,
} from '@a-company/gnomon-contracts';

/** The protocol's name, as the schema index and the handshake name it. */
export const PROTOCOL_NAME = APP_PROTOCOL;

/** A JSON Schema of the subset the validator reads (draft 2020-12 spellings, plus the x- keywords above). */
export type JsonSchema = Record<string, unknown>;

const ISO_DATE_TIME = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$';
const PEM_TEXT = '^-----BEGIN PUBLIC KEY-----\\n[A-Za-z0-9+/=\\n]+-----END PUBLIC KEY-----$';
const SERVER_KEY_ID = `^${APP_SERVER_KEY_ID_PREFIX}[0-9a-f]{64}$`;
/** Base64 of any length (a DER signature, whose length varies). */
const B64 = '^[A-Za-z0-9+/]+={0,2}$';

const str = (extra: JsonSchema = {}): JsonSchema => ({ type: 'string', ...extra });

/** The standard pattern of base64 for `bytes` bytes: the full groups, then the last group with its padding. */
function base64Pattern(bytes: number): string {
  const full = Math.floor(bytes / 3) * 4;
  const rest = bytes % 3;
  if (rest === 0) return `^[A-Za-z0-9+/]{${full}}$`;
  if (rest === 1) return `^[A-Za-z0-9+/]{${full + 2}}==$`;
  return `^[A-Za-z0-9+/]{${full + 3}}=$`;
}

/** Canonical base64, of `bytes` bytes when given (R5; see the header). Without a length, any canonical base64. */
const b64 = (bytes?: number): JsonSchema =>
  bytes === undefined
    ? { type: 'string', pattern: B64, 'x-canonical-base64': true }
    : { type: 'string', pattern: base64Pattern(bytes), 'x-canonical-base64': true, 'x-base64-bytes': bytes };

const oneOf = (values: readonly string[]): JsonSchema => ({ type: 'string', enum: [...values] });
const obj = (properties: Record<string, JsonSchema>, required: readonly string[] = Object.keys(properties)): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  required: [...required],
  properties,
});

/** One session of the app's view (section 2.7). Titles, labels and branches are untrusted text. */
export const SESSION_SCHEMA: JsonSchema = obj(
  {
    alias: str({ pattern: APP_ALIAS_PATTERN.source }),
    project: obj({ alias: str({ pattern: APP_PROJECT_ALIAS_PATTERN.source }), label: str({ maxLength: APP_SESSION_FIELDS.labelMax }) }, ['alias']),
    // open: the app must accept an agent it does not know. The known values are listed, and any string is allowed.
    agent: { type: 'string', maxLength: 32, 'x-open-enum': [...APP_SESSION_FIELDS.agents] },
    state: oneOf(APP_SESSION_FIELDS.states),
    changedAt: str({ pattern: ISO_DATE_TIME }),
    title: str(),
    branch: str(),
  },
  [...APP_SESSION_FIELDS.required],
);

/** The whole closed `server` object: the certificate form or the development form (contracts APP_SERVER_SHAPES). */
const SERVER_SCHEMA: JsonSchema = {
  anyOf: [
    obj({ cert: b64(), sig: b64(), certKey: b64(65) }),
    obj({ publicKey: str({ pattern: PEM_TEXT }) }),
  ],
};

const REASONS = [...new Set([...APP_PROTOCOL_REASONS, ...APP_SHOW_REFUSALS, ...APP_REFUSAL_REASONS])];

/** The names of the messages, as the contracts' APP_MESSAGES names them. */
export const MESSAGE_NAMES = ['hello', 'result', 'authStep', 'pairStep', 'authed', 'waiting', 'paired', 'pairEnded', 'bye', 'notPaired', 'view', 'viewSnapshot', 'viewChanged', 'viewReset', 'show', 'showed', 'error'] as const;
export type MessageName = (typeof MESSAGE_NAMES)[number];

/** Each message's payload schema, by its APP_MESSAGES key. Field sets are the contract's; this adds the value rules. */
export const MESSAGE_SCHEMAS: Readonly<Record<MessageName, JsonSchema>> = {
  hello: obj({ protocols: { type: 'array', minItems: 1, maxItems: 8, items: str({ maxLength: 64, pattern: APP_PROTOCOL_NAME_PATTERN.source }) }, mode: oneOf(APP_PAIR_MODES), commit: b64(32) }),
  result: obj({ protocol: { const: APP_PROTOCOL }, serverEphemeral: b64(65), serverKeyId: str({ pattern: SERVER_KEY_ID }), server: SERVER_SCHEMA, serverSig: b64(64) }),
  authStep: obj({ clientEphemeral: b64(65), sig: b64(), appId: str({ pattern: APP_ID_PATTERN.source }) }),
  pairStep: obj({ clientEphemeral: b64(65), sig: b64(), publicKey: b64(65) }),
  authed: obj({
    appId: str({ pattern: APP_ID_PATTERN.source }),
    scopes: { type: 'array', minItems: 1, items: oneOf([...new Set(APP_GRANT_SCOPES.flat())]) },
    names: { type: 'array', items: oneOf(APP_NAMES) },
    limits: obj(Object.fromEntries(APP_AUTH_LIMIT_KEYS.map((k) => [k, { type: 'integer', minimum: 0 }]))),
    gnomonVersion: str({ maxLength: 64 }),
  }),
  waiting: obj({ state: { const: 'waiting' } }),
  paired: obj({ appId: str({ pattern: APP_ID_PATTERN.source }) }),
  pairEnded: obj({ why: oneOf(APP_PAIR_ENDED_WHYS) }),
  bye: obj({ why: oneOf(APP_BYE_WHYS) }),
  notPaired: obj({}, []),
  view: obj({}, []),
  viewSnapshot: obj({ rev: { type: 'integer', minimum: 0 }, at: str({ pattern: ISO_DATE_TIME }), truncated: { type: 'boolean' }, sessions: { type: 'array', items: SESSION_SCHEMA } }),
  viewChanged: obj({
    base: { type: 'integer', minimum: 0 },
    rev: { type: 'integer', minimum: 0 },
    truncated: { type: 'boolean' },
    set: { type: 'array', items: SESSION_SCHEMA },
    gone: { type: 'array', items: str({ pattern: APP_ALIAS_PATTERN.source }) },
  }),
  viewReset: obj({}, []),
  show: obj({ alias: str({ pattern: APP_ALIAS_PATTERN.source }) }),
  showed: obj({ shown: { const: true } }),
  error: obj(
    {
      code: oneOf(APP_ERROR_CODES),
      reason: oneOf(REASONS),
      next: oneOf(APP_ERROR_NEXT),
      retryAfterMs: { type: 'integer', minimum: 0 },
      protocols: { type: 'array', items: str({ maxLength: 64, pattern: APP_PROTOCOL_NAME_PATTERN.source }) },
    },
    ['code', 'reason', 'next'],
  ),
};

/** Every schema, keyed by APP_MESSAGES name, plus the session item. */
export const APP_SCHEMAS: Readonly<Record<string, JsonSchema>> = {
  session: SESSION_SCHEMA,
  ...MESSAGE_SCHEMAS,
};
