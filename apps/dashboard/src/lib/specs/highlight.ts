/**
 * Tiny, safe TypeScript highlighter for generated specs: returns text segments with a token class, rendered
 * as plain text spans (never HTML). Good enough for the narrow shape codegen emits.
 */
export type Tok = 'kw' | 'str' | 'com' | 'fn' | 'num' | 'plain';
export interface Seg {
  t: Tok;
  s: string;
}

const KW = new Set(['import', 'from', 'await', 'async', 'const', 'let', 'return', 'new']);
const RE =
  /(\/\/.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)/g;

export function highlightLine(line: string): Seg[] {
  const out: Seg[] = [];
  let last = 0;
  for (const m of line.matchAll(RE)) {
    const i = m.index;
    if (i > last) out.push({ t: 'plain', s: line.slice(last, i) });
    const [whole, com, str, num, fn, word] = m;
    const t: Tok = com
      ? 'com'
      : str
        ? 'str'
        : num
          ? 'num'
          : fn
            ? KW.has(fn)
              ? 'kw'
              : 'fn'
            : word && KW.has(word)
              ? 'kw'
              : 'plain';
    out.push({ t, s: whole });
    last = i + whole.length;
  }
  if (last < line.length) out.push({ t: 'plain', s: line.slice(last) });
  return out;
}

export const TOK_CLASS: Record<Tok, string> = {
  kw: 'text-brand font-semibold',
  str: 'text-pass',
  com: 'text-faint italic',
  fn: 'text-info',
  num: 'text-warn',
  plain: '',
};
