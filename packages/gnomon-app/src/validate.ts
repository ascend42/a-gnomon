/**
 * Checks a value against the generated schemas (schemas.ts). A small reader of the keywords those schemas use: type,
 * const, enum, pattern, length and count limits, minimum, items, required, properties, additionalProperties (false),
 * anyOf, and the two x- keywords (canonical base64, with its byte length; an open enum). It returns the list of problems,
 * each with the path it was found at, and never throws on bad input.
 *
 * Two readers of the same schemas (S12):
 *   - validateMessage(name, payload): STRICT. For a message the app writes: closed keys, so an extra field is a problem.
 *   - readIncoming(name, payload): TOLERANT. For a message Gnomon sends: an extra field is ignored, as the protocol
 *     promises it may add one. Every field it does read is still checked, base64 included.
 * Both use own properties only (Object.hasOwn), so an inherited name such as `constructor` is never a known key.
 */
import { Buffer } from 'node:buffer';
import { isCanonicalAppBase64 } from '@a-company/gnomon-contracts';
import { APP_SCHEMAS, type JsonSchema, type MessageName } from './schemas.js';

export type { MessageName } from './schemas.js';

export interface SchemaOptions {
  /** Ignore keys the schema does not name, as a reader of Gnomon's messages must. Off: closed keys (a writer's check). */
  readonly tolerant?: boolean;
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

/** The problems of `value` against `schema`, at `path` ('' is the root). Empty means it conforms. */
export function validateSchema(schema: JsonSchema, value: unknown, path = '', options: SchemaOptions = {}): string[] {
  const where = path === '' ? 'value' : path;
  const problems: string[] = [];
  if (schema.anyOf !== undefined) {
    const branches = schema.anyOf as JsonSchema[];
    if (!branches.some((b) => validateSchema(b, value, path, options).length === 0)) problems.push(`${where}: matches none of the allowed shapes`);
    return problems;
  }
  if (schema.const !== undefined && value !== schema.const) problems.push(`${where}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum !== undefined && !(schema.enum as unknown[]).includes(value)) problems.push(`${where}: not one of the allowed values`);
  if (schema.type !== undefined) {
    const want = schema.type as string;
    const got = typeOf(value);
    const ok = want === 'number' ? got === 'number' || got === 'integer' : got === want;
    if (!ok) {
      problems.push(`${where}: must be ${want}, got ${got}`);
      return problems;
    }
  }
  if (typeof value === 'string') {
    if (schema.pattern !== undefined && !new RegExp(schema.pattern as string).test(value)) problems.push(`${where}: does not match the pattern`);
    if (schema.maxLength !== undefined && value.length > (schema.maxLength as number)) problems.push(`${where}: longer than ${schema.maxLength}`);
    if (schema.minLength !== undefined && value.length < (schema.minLength as number)) problems.push(`${where}: shorter than ${schema.minLength}`);
    if (schema['x-canonical-base64'] === true) {
      if (!isCanonicalAppBase64(value)) problems.push(`${where}: is not canonical base64`);
      else if (schema['x-base64-bytes'] !== undefined && Buffer.from(value, 'base64').length !== (schema['x-base64-bytes'] as number)) problems.push(`${where}: is not ${schema['x-base64-bytes']} bytes`);
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < (schema.minimum as number)) problems.push(`${where}: below ${schema.minimum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < (schema.minItems as number)) problems.push(`${where}: needs at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > (schema.maxItems as number)) problems.push(`${where}: more than ${schema.maxItems} items`);
    if (schema.items !== undefined) value.forEach((item, i) => problems.push(...validateSchema(schema.items as JsonSchema, item, `${path}[${i}]`, options)));
  }
  if (typeOf(value) === 'object') {
    const o = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
    for (const key of (schema.required ?? []) as string[]) if (!Object.hasOwn(o, key)) problems.push(`${path}.${key}: missing`);
    for (const key of Object.keys(o)) {
      if (Object.hasOwn(props, key)) problems.push(...validateSchema(props[key]!, o[key], `${path}.${key}`, options));
      else if (schema.additionalProperties === false && options.tolerant !== true) problems.push(`${path}.${key}: not allowed`);
    }
  }
  return problems;
}

/** STRICT: the problems of a message the app writes, against the named message's schema. */
export function validateMessage(name: MessageName, payload: unknown): string[] {
  return messageProblems(name, payload, {});
}

/** TOLERANT: the problems of a message Gnomon sent that this app reads. An extra field or an unknown agent is not one. */
export function readIncoming(name: MessageName, payload: unknown): string[] {
  return messageProblems(name, payload, { tolerant: true });
}

function messageProblems(name: MessageName, payload: unknown, options: SchemaOptions): string[] {
  const schema = Object.hasOwn(APP_SCHEMAS, name) ? APP_SCHEMAS[name] : undefined;
  if (schema === undefined) return [`unknown message ${String(name)}`];
  return validateSchema(schema, payload, '', options);
}
