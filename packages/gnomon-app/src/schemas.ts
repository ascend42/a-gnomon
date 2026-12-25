/**
 * The JSON Schemas of gnomon-app:v1's messages, generated from the contracts (app.ts) at build time. Nothing here is a
 * hand copy of a closed list: each enum, field set, pattern and limit is read from the contract constants.
 *
 * Wire form: the handshake's plain messages (hello, result, the two steps) are single JSON objects before step 4. From
 * step 4 each message is a payload inside an encrypted frame. The socket (step 2e) owns the envelope; a fixture names a
 * message by its APP_MESSAGES key, and its `payload` is checked against the schema here.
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

/** A JSON Schema of the subset the validator reads (draft 2020-12 spellings). */
export type JsonSchema = Record<string, unknown>;

const B64 = '^[A-Za-z0-9+/]+={0,2}$';
const ISO_DATE_TIME = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$';
const PEM_TEXT = '^-----BEGIN PUBLIC KEY-----\\n[A-Za-z0-9+/=\\n]+-----END PUBLIC KEY-----$';
const SERVER_KEY_ID = `^${APP_SERVER_KEY_ID_PREFIX}[0-9a-f]{64}$`;

const str = (extra: JsonSchema = {}): JsonSchema => ({ type: 'string', ...extra });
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
    // open: the app must accept an agent it does not know (design 2.7). The known values are listed, and any string is allowed.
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
    obj({ cert: str({ pattern: B64 }), sig: str({ pattern: B64 }), certKey: str({ pattern: B64 }) }),
    obj({ publicKey: str({ pattern: PEM_TEXT }) }),
  ],
};

const REASONS = [...new Set([...APP_PROTOCOL_REASONS, ...APP_SHOW_REFUSALS, ...APP_REFUSAL_REASONS])];

/** Each message's payload schema, by its APP_MESSAGES key. Field sets are the contract's; this adds the value rules. */
/** The names of the messages, as the contracts' APP_MESSAGES names them. */
export const MESSAGE_NAMES = ['hello', 'result', 'authStep', 'pairStep', 'authed', 'waiting', 'paired', 'pairEnded', 'bye', 'notPaired', 'view', 'viewSnapshot', 'viewChanged', 'viewReset', 'show', 'showed', 'error'] as const;
export type MessageName = (typeof MESSAGE_NAMES)[number];

export const MESSAGE_SCHEMAS: Readonly<Record<MessageName, JsonSchema>> = {
  hello: obj({ protocols: { type: 'array', minItems: 1, maxItems: 8, items: str({ maxLength: 64 }) }, mode: oneOf(APP_PAIR_MODES), commit: str({ pattern: B64 }) }),
  result: obj({ protocol: { const: APP_PROTOCOL }, serverEphemeral: str({ pattern: B64 }), serverKeyId: str({ pattern: SERVER_KEY_ID }), server: SERVER_SCHEMA, serverSig: str({ pattern: B64 }) }),
  authStep: obj({ clientEphemeral: str({ pattern: B64 }), sig: str({ pattern: B64 }), appId: str({ pattern: APP_ID_PATTERN.source }) }),
  pairStep: obj({ clientEphemeral: str({ pattern: B64 }), sig: str({ pattern: B64 }), publicKey: str({ pattern: B64 }) }),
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
      protocols: { type: 'array', items: str({ maxLength: 64 }) },
    },
    ['code', 'reason', 'next'],
  ),
};

/** Every schema, keyed by APP_MESSAGES name, plus the session item. */
export const APP_SCHEMAS: Readonly<Record<string, JsonSchema>> = {
  session: SESSION_SCHEMA,
  ...MESSAGE_SCHEMAS,
};
