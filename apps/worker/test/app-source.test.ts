import { describe, expect, it } from 'vitest';
import { toolDefinitions, toolsFor } from '../src/agent/tools.ts';
import { StaleRefError } from '../src/browser/snapshot.ts';
import { AppRefs, countRole, formatAppSnapshot, parseSource, visibleTexts } from '../src/device/source.ts';

// Trimmed page sources in the shapes UiAutomator2, XCUITest and Mac2 return.
const ANDROID = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy rotation="0">
  <android.widget.FrameLayout class="android.widget.FrameLayout" bounds="[0,0][1080,2400]" displayed="true">
    <android.view.View class="android.view.View" content-desc="Helton TEST 2" bounds="[60,400][1020,560]" displayed="true"/>
    <android.widget.Button class="android.widget.Button" text="" content-desc="当日予約" clickable="true" bounds="[400,900][660,1100]" displayed="true"/>
    <android.widget.Button class="android.widget.Button" content-desc="受付済み" clickable="true" enabled="false" bounds="[270,1300][810,1400]" displayed="true"/>
    <android.widget.EditText class="android.widget.EditText" text="hello &amp; bye" hint="メモ" clickable="true" focused="true" bounds="[60,1500][1020,1600]" displayed="true"/>
    <android.widget.EditText class="android.widget.EditText" password="true" text="secret" hint="パスワード" clickable="true" bounds="[60,1700][1020,1800]" displayed="true"/>
    <android.widget.EditText class="android.widget.EditText" text="localhost/users/t/1/eyJraWQiOiI1eEFLL0lnSVRmZTNTTU1kc0hveExGR3h6Z1dqQWhs.eyJzdWIiOiI1NzU0In0.sig?app=true" clickable="true" bounds="[60,40][1020,140]" displayed="true"/>
    <android.widget.TextView class="android.widget.TextView" text="画面の外" bounds="[60,2600][1020,2700]" displayed="true"/>
    <android.widget.TextView class="android.widget.TextView" text="隠れた文字" bounds="[60,1900][1020,2000]" displayed="false"/>
  </android.widget.FrameLayout>
</hierarchy>`;

const IOS = `<?xml version="1.0" encoding="UTF-8"?><AppiumAUT>
<XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Miracle" label="Miracle" x="0" y="0" width="402" height="874" visible="true">
  <XCUIElementTypeButton type="XCUIElementTypeButton" name="reserve" label="予約する" x="20" y="300" width="110" height="80" visible="true" enabled="true"/>
  <XCUIElementTypeOther type="XCUIElementTypeOther" label="予約する" x="20" y="300" width="110" height="80" visible="true"/>
  <XCUIElementTypeSwitch type="XCUIElementTypeSwitch" label="通知" value="1" x="20" y="400" width="60" height="30" visible="true" enabled="true"/>
  <XCUIElementTypeSecureTextField type="XCUIElementTypeSecureTextField" label="パスワード" value="hunter2" x="20" y="450" width="300" height="40" visible="true"/>
</XCUIElementTypeApplication></AppiumAUT>`;

describe('app page source (Phase 10)', () => {
  it('parses Android XML into a numbered snapshot with roles, states and masked passwords', () => {
    const root = parseSource(ANDROID);
    const snap = formatAppSnapshot(root, 'android', 3, 'Screen: home', { width: 1080, height: 2400 });
    const lines = snap.text.split('\n');
    expect(lines[0]).toBe('Screen: home');
    expect(snap.text).toContain('[e3-2] button "当日予約"');
    expect(snap.text).toContain('button "受付済み" disabled');
    expect(snap.text).toContain('textbox "メモ" value="hello & bye" focused');
    expect(snap.text).toContain('password "パスワード" value="••••"');
    expect(snap.text).not.toContain('secret');
    expect(snap.text).toContain('text "画面の外" offscreen');
    expect(snap.text).not.toContain('隠れた文字');
    const btn = snap.elements.find((e) => e.name === '当日予約')!;
    expect(btn).toMatchObject({
      x: 530,
      y: 1000,
      rect: { x: 400, y: 900, width: 260, height: 200 },
      selector: '~当日予約',
    });
  });

  it('scrubs access tokens an app shows (a browser address bar) before anything reads them', () => {
    const root = parseSource(ANDROID);
    const snap = formatAppSnapshot(root, 'android', 1, '', null);
    expect(snap.text).toContain('localhost/users/t/1/[token]?app=true');
    expect(snap.text).not.toContain('eyJ');
    expect(visibleTexts(root, 'android').join(' ')).not.toContain('eyJ');
  });

  it('maps XCUITest types, drops a container that repeats its child, reads switches and hides secure text', () => {
    const snap = formatAppSnapshot(parseSource(IOS), 'ios', 1, '', null);
    expect(snap.text.match(/"予約する"/g)).toHaveLength(1);
    expect(snap.text).toContain('button "予約する"');
    expect(snap.text).toContain('switch "通知" value="1" checked');
    expect(snap.text).not.toContain('hunter2');
    expect(countRole(parseSource(IOS), 'ios', 'button')).toBe(1);
  });

  it('only visible texts count for text checks', () => {
    const texts = visibleTexts(parseSource(ANDROID), 'android');
    expect(texts).toContain('当日予約');
    expect(texts).not.toContain('隠れた文字');
  });

  it('refs follow the web contract: only the latest snapshot generation is valid', () => {
    const refs = new AppRefs();
    const gen = refs.next();
    const snap = formatAppSnapshot(parseSource(ANDROID), 'android', gen, '', null);
    refs.set(snap.elements);
    expect(refs.element(`e${gen}-1`).name).toBe('Helton TEST 2');
    refs.invalidate();
    expect(() => refs.element(`e${gen}-1`)).toThrow(StaleRefError);
    refs.next();
    expect(() => refs.element(`e${gen}-1`)).toThrow(StaleRefError);
  });
});

describe('tools per platform', () => {
  it('apps have no hover or select_option, and describe taps and swipes', () => {
    expect(toolsFor('web')).toContain('hover');
    expect(toolsFor('android')).not.toContain('hover');
    expect(toolsFor('ios')).not.toContain('select_option');
    const scroll = toolDefinitions('android').find((t) => t.name === 'scroll')!;
    expect(scroll.description).toMatch(/swipe/i);
    expect(JSON.stringify(scroll.input_schema)).toContain('"left"');
    expect(JSON.stringify(scroll.input_schema)).toContain('"ref"');
  });
});

describe('iOS label echoes', () => {
  it('drops a text that repeats the button it sits in (child or sibling)', () => {
    const xml = `<AppiumAUT><XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Settings" x="0" y="0" width="402" height="874" visible="true">
      <XCUIElementTypeCell type="XCUIElementTypeCell" x="0" y="100" width="402" height="52" visible="true" enabled="true">
        <XCUIElementTypeButton type="XCUIElementTypeButton" label="Accessibility" x="0" y="100" width="402" height="52" visible="true" enabled="true"/>
        <XCUIElementTypeStaticText type="XCUIElementTypeStaticText" value="Accessibility" x="60" y="114" width="120" height="22" visible="true"/>
      </XCUIElementTypeCell>
      <XCUIElementTypeButton type="XCUIElementTypeButton" label="Camera" x="0" y="160" width="402" height="52" visible="true" enabled="true">
        <XCUIElementTypeStaticText type="XCUIElementTypeStaticText" value="Camera" x="60" y="174" width="80" height="22" visible="true"/>
      </XCUIElementTypeButton>
      <XCUIElementTypeStaticText type="XCUIElementTypeStaticText" value="Camera" x="10" y="400" width="80" height="22" visible="true"/>
    </XCUIElementTypeApplication></AppiumAUT>`;
    const text = formatAppSnapshot(parseSource(xml), 'ios', 1, '', null).text;
    expect(text).toContain('button "Accessibility"');
    expect(text).not.toContain('text "Accessibility"');
    expect(text.match(/text "Camera"/g)).toHaveLength(1); // the separate label elsewhere stays
  });
});

// Mac2 (Tauri/WKWebView): a text and its group carry the same label and frame, and one element often
// repeats its text in label, title and value.
const MAC = `<?xml version="1.0" encoding="UTF-8"?><AppiumAUT>
<XCUIElementTypeApplication elementType="2" label="" title="ai-tel-front" x="0" y="0" width="1470" height="956" enabled="true">
  <XCUIElementTypeWindow elementType="4" title="AI電話" label="" x="15" y="33" width="1440" height="900" enabled="true">
    <XCUIElementTypeGroup elementType="3" label="今日" title="" x="40" y="200" width="40" height="18" enabled="true">
      <XCUIElementTypeStaticText elementType="48" label="今日" title="今日" value="今日" x="40" y="200" width="40" height="18" enabled="true"/>
    </XCUIElementTypeGroup>
    <XCUIElementTypeStaticText elementType="48" label="12/24" value="12/24" x="84" y="200" width="40" height="18" enabled="true"/>
  </XCUIElementTypeWindow>
</XCUIElementTypeApplication></AppiumAUT>`;

describe('macOS counts', () => {
  it('counts a text once per place on screen, not once per attribute or nesting', () => {
    const root = parseSource(MAC);
    const texts = visibleTexts(root, 'macos');
    // group + its text: two elements, each counted once (was four: label, title and value)
    expect(texts.filter((t) => t === '今日')).toHaveLength(2);
    expect(countRole(root, 'macos', 'text', '今日')).toBeLessThanOrEqual(1);
    expect(countRole(root, 'macos', 'text', '12/24')).toBe(1);
  });
});
