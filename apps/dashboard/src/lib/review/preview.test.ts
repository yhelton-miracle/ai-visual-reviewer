import { describe, expect, it } from 'vitest';
import { githubLines, slackLines, slackView } from './preview.ts';

describe('destination previews', () => {
  it('turns GitHub markdown into safe segments', () => {
    const lines = githubLines(
      '<!-- ai-visual-review -->\n## 🔧 Changes\n- **[Major] Bug** — &lt;script&gt; \\*x\\* @\u200bbob ([screenshot](https://d/s))\n[evil](javascript:alert(1))',
    );
    expect(lines[0]).toEqual({ kind: 'h2', segs: [{ t: 'text', v: '🔧 Changes' }] });
    expect(lines[1]).toEqual({
      kind: 'li',
      segs: [
        { t: 'bold', v: '[Major] Bug' },
        { t: 'text', v: ' — <script> *x* @bob (' },
        { t: 'link', v: 'screenshot', href: 'https://d/s' },
        { t: 'text', v: ')' },
      ],
    });
    expect(JSON.stringify(lines[2])).not.toContain('"t":"link"');
  });

  it('turns Slack mrkdwn into segments with mentions and quotes', () => {
    expect(slackLines('<@U1> <https://x.test/pr|Notes &lt;b&gt;>\n>&lt;!channel&gt; *hi*')).toEqual([
      {
        kind: 'p',
        segs: [
          { t: 'mention', v: '@U1' },
          { t: 'text', v: ' ' },
          { t: 'link', v: 'Notes <b>', href: 'https://x.test/pr' },
        ],
      },
      {
        kind: 'quote',
        segs: [
          { t: 'text', v: '<!channel> ' },
          { t: 'bold', v: 'hi' },
        ],
      },
    ]);
    const v = slackView({
      blocks: [
        { type: 'header', text: { text: 'H' } },
        { type: 'actions', elements: [{ text: { text: 'Open' }, url: 'https://d' }] },
      ],
    });
    expect(v).toEqual({ header: 'H', sections: [], buttons: [{ label: 'Open', href: 'https://d' }] });
  });
});
