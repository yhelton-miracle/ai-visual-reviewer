/**
 * Text-only previews of what each destination will show (§5.23 "Preview" tabs). Output is plain segments
 * rendered by Svelte (escaped), never HTML strings, so user text cannot inject markup into the dashboard.
 */
export type Seg =
  | { t: 'text'; v: string }
  | { t: 'bold'; v: string }
  | { t: 'em'; v: string }
  | { t: 'code'; v: string }
  | { t: 'link'; v: string; href: string }
  | { t: 'mention'; v: string };

export type Line =
  { kind: 'h2' | 'h3' | 'p' | 'li' | 'quote' | 'task' | 'sub'; segs: Seg[] } | { kind: 'blank' };

const ZWSP = /\u200b/g;
const unescapeEntities = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const safeHref = (h: string) => (/^https?:\/\//i.test(h) ? h : '#');

/** GitHub markdown (as produced by toGithubMarkdown) → lines of inline segments. */
export function githubLines(md: string): Line[] {
  const out: Line[] = [];
  for (const raw of md.split('\n')) {
    if (raw.startsWith('<!--')) continue;
    if (!raw.trim()) {
      if (out.at(-1)?.kind !== 'blank') out.push({ kind: 'blank' });
      continue;
    }
    let kind: Exclude<Line['kind'], 'blank'> = 'p';
    let body = raw;
    if (raw.startsWith('### ')) [kind, body] = ['h3', raw.slice(4)];
    else if (raw.startsWith('## ')) [kind, body] = ['h2', raw.slice(3)];
    else if (raw.startsWith('- [ ] ')) [kind, body] = ['task', raw.slice(6)];
    else if (raw.startsWith('- ')) [kind, body] = ['li', raw.slice(2)];
    else if (raw.startsWith('> ')) [kind, body] = ['quote', raw.slice(2)];
    else if (raw.startsWith('<sub>')) [kind, body] = ['sub', raw.replace(/<\/?sub>/g, '')];
    out.push({ kind, segs: githubInline(body) });
  }
  return out;
}

function githubInline(s: string): Seg[] {
  const segs: Seg[] = [];
  const re = /\*\*(.+?)\*\*|(?<!\\)_(.+?)(?<!\\)_|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|<br>/g;
  let i = 0;
  const text = (v: string) => v && segs.push({ t: 'text', v: clean(v) });
  for (const mt of s.matchAll(re)) {
    text(s.slice(i, mt.index));
    if (mt[1] !== undefined) segs.push({ t: 'bold', v: clean(mt[1]) });
    else if (mt[2] !== undefined) segs.push({ t: 'em', v: clean(mt[2]) });
    else if (mt[3] !== undefined) segs.push({ t: 'link', v: clean(mt[3]), href: safeHref(mt[4] ?? '') });
    else segs.push({ t: 'text', v: '\n' });
    i = mt.index + mt[0].length;
  }
  text(s.slice(i));
  return segs;
}
const clean = (s: string) => unescapeEntities(s.replace(/\\([\\`*_{}[\]()#+!|~])/g, '$1')).replace(ZWSP, '');

/** Slack mrkdwn → lines of segments (`*bold*`, `<url|label>`, `<@U…>` mentions, `>` quotes). */
export function slackLines(mrkdwn: string): Line[] {
  return mrkdwn.split('\n').map((raw) => {
    const quote = raw.startsWith('>');
    return { kind: quote ? 'quote' : 'p', segs: slackInline(quote ? raw.slice(1) : raw) };
  });
}

function slackInline(s: string): Seg[] {
  const segs: Seg[] = [];
  const re =
    /\*([^*\n]+)\*|<(https?:\/\/[^|>]+)\|([^>]+)>|<(@[A-Z0-9]+|!subteam\^[A-Z0-9]+|!here|!channel)>|`([^`]+)`/g;
  let i = 0;
  const text = (v: string) => v && segs.push({ t: 'text', v: unescapeEntities(v).replace(ZWSP, '') });
  for (const mt of s.matchAll(re)) {
    text(s.slice(i, mt.index));
    if (mt[1] !== undefined) segs.push({ t: 'bold', v: unescapeEntities(mt[1]).replace(ZWSP, '') });
    else if (mt[2] !== undefined)
      segs.push({ t: 'link', v: unescapeEntities(mt[3] ?? ''), href: safeHref(mt[2]) });
    else if (mt[4] !== undefined)
      segs.push({
        t: 'mention',
        v: mt[4].startsWith('!subteam') ? `@${mt[4].split('^')[1]}` : mt[4].replace('!', '@'),
      });
    else segs.push({ t: 'code', v: mt[5] ?? '' });
    i = mt.index + mt[0].length;
  }
  text(s.slice(i));
  return segs;
}

interface SlackBlock {
  type: string;
  text?: { text?: string };
  elements?: { text?: { text?: string }; url?: string }[];
}
export interface SlackView {
  header: string | null;
  sections: Line[][];
  buttons: { label: string; href: string }[];
}
/** Pulls the parts of a Block Kit message we preview. */
export function slackView(msg: unknown): SlackView {
  const blocks = ((msg as { blocks?: SlackBlock[] } | null)?.blocks ?? []) as SlackBlock[];
  const view: SlackView = { header: null, sections: [], buttons: [] };
  for (const b of blocks) {
    if (b.type === 'header') view.header = b.text?.text ?? null;
    else if (b.type === 'section' && b.text?.text) view.sections.push(slackLines(b.text.text));
    else if (b.type === 'actions')
      for (const e of b.elements ?? [])
        view.buttons.push({ label: e.text?.text ?? '', href: safeHref(e.url ?? '') });
  }
  return view;
}
