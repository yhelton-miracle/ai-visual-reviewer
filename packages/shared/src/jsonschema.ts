/**
 * Converts a JSON schema (from `z.toJSONSchema`) into the subset accepted by Claude structured outputs:
 * every object gets `additionalProperties: false` and all properties `required`; unsupported keywords
 * (numeric/string/array-size constraints, patterns, defaults) are removed. The full zod schema is still
 * used to validate the model output client-side, so the dropped constraints are enforced there.
 */
const DROP = new Set([
  '$schema',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'default',
  'examples',
  'contentEncoding',
  'contentMediaType',
]);

export function toStructuredOutputSchema(schema: unknown): Record<string, unknown> {
  return walk(schema) as Record<string, unknown>;
}

function walk(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(walk);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (DROP.has(k)) continue;
    if (k === 'format' && typeof v === 'string' && !SUPPORTED_FORMATS.has(v)) continue;
    out[k] =
      k === 'properties' && v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, walk(pv)]))
        : walk(v);
  }
  if (out.type === 'object' || out.properties) {
    out.additionalProperties = false;
    out.required = Object.keys((out.properties as Record<string, unknown> | undefined) ?? {});
  }
  return out;
}

const SUPPORTED_FORMATS = new Set([
  'date-time',
  'time',
  'date',
  'duration',
  'email',
  'hostname',
  'uri',
  'ipv4',
  'ipv6',
  'uuid',
]);
