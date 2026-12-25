/**
 * Checks a value against the generated schemas (schemas.ts). A small reader of the keywords those schemas use: type,
 * const, enum, pattern, length and count limits, minimum, items, required, properties, additionalProperties (false),
 * and anyOf. It returns the list of problems, each with the path it was found at, and never throws on bad input.
 */
import { APP_SCHEMAS, type JsonSchema, type MessageName } from './schemas.js';

export type { MessageName } from './schemas.js';

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

/** The problems of `value` against `schema`, at `path` ('' is the root). Empty means it conforms. */
export function validateSchema(schema: JsonSchema, value: unknown, path = ''): string[] {
  const where = path === '' ? 'value' : path;
  const problems: string[] = [];
  if (schema.anyOf !== undefined) {
    const branches = schema.anyOf as JsonSchema[];
    if (!branches.some((b) => validateSchema(b, value, path).length === 0)) problems.push(`${where}: matches none of the allowed shapes`);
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
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < (schema.minimum as number)) problems.push(`${where}: below ${schema.minimum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < (schema.minItems as number)) problems.push(`${where}: needs at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > (schema.maxItems as number)) problems.push(`${where}: more than ${schema.maxItems} items`);
    if (schema.items !== undefined) value.forEach((item, i) => problems.push(...validateSchema(schema.items as JsonSchema, item, `${path}[${i}]`)));
  }
  if (typeOf(value) === 'object') {
    const o = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
    for (const key of (schema.required ?? []) as string[]) if (!(key in o)) problems.push(`${path}.${key}: missing`);
    for (const key of Object.keys(o)) {
      if (key in props) problems.push(...validateSchema(props[key]!, o[key], `${path}.${key}`));
      else if (schema.additionalProperties === false) problems.push(`${path}.${key}: not allowed`);
    }
  }
  return problems;
}

/** The problems of a message payload against the named message's schema. */
export function validateMessage(name: MessageName, payload: unknown): string[] {
  const schema = APP_SCHEMAS[name];
  if (schema === undefined) return [`unknown message ${String(name)}`];
  return validateSchema(schema, payload);
}
