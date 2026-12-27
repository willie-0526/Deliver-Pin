/**
 * DeliverPin POS Escape PIN — Phase A Canonical JSON Serialization (RFC 8785 JCS)
 *
 * Pure deterministic JSON Canonicalization Scheme serializer matching RFC 8785:
 * - Object keys sorted by UTF-16 code units (standard JS lexicographic compare `<` / `>`).
 * - Numbers formatted using ECMAScript `JSON.stringify` rules (`-0` serialized as `0`).
 * - Rejects `NaN`, `Infinity`, `-Infinity`, `undefined`, functions, symbols, circular refs.
 * - Rejects forbidden prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 * - Enforces maximum nesting depth to guard against parser DoS.
 */

export const DEFAULT_MAX_JCS_DEPTH = 16;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function compareUtf16CodeUnits(a: string, b: string): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function serializeString(value: string): string {
  // Reject lone surrogates so output is strictly valid UTF-8 per RFC 8785 §3.2.2.2
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new Error('Lone high surrogate is not allowed in canonical JSON.');
      }
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error('Lone low surrogate is not allowed in canonical JSON.');
    }
  }
  return JSON.stringify(value);
}

function serializeValue(value: unknown, depth: number, maxDepth: number, seen: Set<object>): string {
  if (depth > maxDepth) {
    throw new Error(`JSON nesting depth exceeds maximum (${maxDepth}).`);
  }

  if (value === null) return 'null';

  const type = typeof value;
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'string') return serializeString(value as string);
  if (type === 'number') {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new Error('Non-finite numbers are not allowed in canonical JSON.');
    }
    if (Object.is(num, -0)) return '0';
    return JSON.stringify(num);
  }
  if (type !== 'object') {
    throw new Error(`Unsupported value type in canonical JSON: ${type}`);
  }

  const obj = value as object;
  if (seen.has(obj)) {
    throw new Error('Circular reference detected in canonical JSON input.');
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      const parts: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        parts.push(serializeValue(obj[i], depth + 1, maxDepth, seen));
      }
      return `[${parts.join(',')}]`;
    }

    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) {
      throw new Error('Only plain objects are allowed in canonical JSON.');
    }

    const keys = Object.keys(obj).sort(compareUtf16CodeUnits);
    const parts: string[] = [];
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Forbidden object key in canonical JSON: ${key}`);
      }
      const propVal = (obj as Record<string, unknown>)[key];
      if (propVal === undefined) {
        continue;
      }
      parts.push(`${serializeString(key)}:${serializeValue(propVal, depth + 1, maxDepth, seen)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(obj);
  }
}

export function canonicalizeJcs(value: unknown, maxDepth = DEFAULT_MAX_JCS_DEPTH): string {
  return serializeValue(value, 0, maxDepth, new Set<object>());
}

/**
 * Strictly parses untrusted UTF-8 JSON bytes while defending against:
 * - Invalid UTF-8 byte sequences (fatal TextDecoder)
 * - UTF-8 BOM prefix
 * - Excessive nesting depth before `JSON.parse` allocates deep trees
 * - Duplicate object keys
 * - Prototype-pollution keys (`__proto__`, `constructor`, `prototype`)
 */
export function parseSafeJsonBytes(
  bytes: Uint8Array,
  options: { maxBytes: number; maxDepth: number }
): { ok: true; value: unknown } | { ok: false; code: 'SIZE_EXCEEDED' | 'INVALID_UTF8' | 'BOM_FORBIDDEN' | 'DEPTH_EXCEEDED' | 'INVALID_JSON' | 'FORBIDDEN_KEY' | 'DUPLICATE_KEY'; message: string } {
  if (bytes.byteLength > options.maxBytes) {
    return {
      ok: false,
      code: 'SIZE_EXCEEDED',
      message: `Payload exceeds maximum size of ${options.maxBytes} bytes.`,
    };
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      ok: false,
      code: 'BOM_FORBIDDEN',
      message: 'UTF-8 byte order mark (BOM) is not permitted.',
    };
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, code: 'INVALID_UTF8', message: 'Payload is not valid UTF-8.' };
  }

  // Lightweight lexical scan for depth, duplicate keys, and forbidden keys before returning parsed object
  const scan = scanJsonSafety(text, options.maxDepth);
  if (!scan.ok) return scan;

  try {
    const parsed = JSON.parse(text) as unknown;
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, code: 'INVALID_JSON', message: 'Payload is not valid JSON.' };
  }
}

type Frame = { kind: 'object'; keys: Set<string>; expectingKey: boolean; justReadKey: boolean } | { kind: 'array' };

function scanJsonSafety(
  text: string,
  maxDepth: number
): { ok: true } | { ok: false; code: 'DEPTH_EXCEEDED' | 'INVALID_JSON' | 'FORBIDDEN_KEY' | 'DUPLICATE_KEY'; message: string } {
  const stack: Frame[] = [];
  let i = 0;
  const len = text.length;

  const skipWs = () => {
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
      else break;
    }
  };

  const readJsonString = (): string | null => {
    if (text[i] !== '"') return null;
    const start = i;
    i++;
    while (i < len) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        try {
          return JSON.parse(text.slice(start, i)) as string;
        } catch {
          return null;
        }
      }
      if (text.charCodeAt(i) < 0x20) return null;
      i++;
    }
    return null;
  };

  while (i < len) {
    skipWs();
    if (i >= len) break;
    const ch = text[i];
    const top = stack[stack.length - 1];

    if (ch === '{') {
      if (stack.length >= maxDepth) {
        return { ok: false, code: 'DEPTH_EXCEEDED', message: `JSON nesting exceeds ${maxDepth} levels.` };
      }
      stack.push({ kind: 'object', keys: new Set<string>(), expectingKey: true, justReadKey: false });
      i++;
      continue;
    }
    if (ch === '[') {
      if (stack.length >= maxDepth) {
        return { ok: false, code: 'DEPTH_EXCEEDED', message: `JSON nesting exceeds ${maxDepth} levels.` };
      }
      stack.push({ kind: 'array' });
      i++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      const popped = stack.pop();
      if (!popped || (ch === '}' && popped.kind !== 'object') || (ch === ']' && popped.kind !== 'array')) {
        return { ok: false, code: 'INVALID_JSON', message: 'Mismatched JSON brackets.' };
      }
      i++;
      continue;
    }
    if (ch === ':') {
      if (top && top.kind === 'object') {
        top.justReadKey = false;
        top.expectingKey = false;
      }
      i++;
      continue;
    }
    if (ch === ',') {
      if (top && top.kind === 'object') {
        top.expectingKey = true;
        top.justReadKey = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      const str = readJsonString();
      if (str === null) {
        return { ok: false, code: 'INVALID_JSON', message: 'Malformed JSON string literal.' };
      }
      if (top && top.kind === 'object' && top.expectingKey) {
        if (FORBIDDEN_KEYS.has(str)) {
          return { ok: false, code: 'FORBIDDEN_KEY', message: `Forbidden key detected: ${str}` };
        }
        if (top.keys.has(str)) {
          return { ok: false, code: 'DUPLICATE_KEY', message: `Duplicate JSON key detected: ${str}` };
        }
        top.keys.add(str);
        top.expectingKey = false;
        top.justReadKey = true;
      }
      continue;
    }
    // Primitive token (number, true, false, null)
    while (i < len && !' \t\n\r,}]'.includes(text[i])) i++;
  }

  return { ok: true };
}
