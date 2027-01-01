import assert from 'node:assert/strict';
import test from 'node:test';
import { hasStyle, plainValue, richHtml, richPlain } from '../src/bot/rich-text.js';
import { renderAlert } from '../src/bot/alerts.js';
import { renderNotice } from '../src/bot/notify.js';
import { captionLength } from '../src/bot/notice-image.js';
import { styledText, tokenBodies } from '../src/bot/auto-emojis.js';
import { screenText } from '../src/bot/design.js';

// Owner's rule (2027-01-02): monospace, underline, quotes and quotes that open and close can be used in every written message.
test('every Telegram text style is kept, and anything else stays as typed', () => {
  assert.equal(richHtml('<b>a</b> <i>b</i> <u>c</u> <s>d</s> <code>e</code> <tg-spoiler>f</tg-spoiler>'), '<b>a</b> <i>b</i> <u>c</u> <s>d</s> <code>e</code> <tg-spoiler>f</tg-spoiler>');
  assert.equal(richHtml('<pre>line 1\nline 2</pre>'), '<pre>line 1\nline 2</pre>');
  assert.equal(richHtml('<blockquote>said & done</blockquote>'), '<blockquote>said &amp; done</blockquote>');
  assert.equal(richHtml('<blockquote expandable>long <b>text</b></blockquote>'), '<blockquote expandable>long <b>text</b></blockquote>');
  assert.equal(richHtml('<a href="https://t.me/shop?a=1&b=2">open</a>'), '<a href="https://t.me/shop?a=1&amp;b=2">open</a>');
  assert.equal(richHtml('<a href="javascript:x">no</a> <script>x</script> 5 < 6'), '&lt;a href="javascript:x"&gt;no&lt;/a&gt; &lt;script&gt;x&lt;/script&gt; 5 &lt; 6');
});

test('a style that is not closed is closed, and one that cannot nest is shown as typed', () => {
  assert.equal(richHtml('<blockquote expandable>open <u>quote'), '<blockquote expandable>open <u>quote</u></blockquote>');
  assert.equal(richHtml('<pre><b>k</b></pre>'), '<pre>&lt;b&gt;k&lt;/b&gt;</pre>');
  assert.equal(richHtml('<blockquote>a <blockquote>b</blockquote></blockquote>'), '<blockquote>a &lt;blockquote&gt;b</blockquote>&lt;/blockquote&gt;');
  assert.equal(richHtml('<b><blockquote>q</blockquote></b>'), '<b>&lt;blockquote&gt;q&lt;/blockquote&gt;</b>');
});

test('without its styles a text reads the same, and only a real style counts as one', () => {
  assert.equal(richPlain('<b>Sale</b> <blockquote expandable>5 < 6</blockquote> <x>'), 'Sale 5 < 6 <x>');
  assert.equal(hasStyle('5 < 6 </b> <x>'), false);
  assert.equal(hasStyle('<u>x</u>'), true);
  assert.equal(captionLength('<b>Hi</b> {e12}'), 5);
});

test('a written plain-text message goes out styled, with the same words unstyled as the fallback', () => {
  const body = { chat_id: 1, text: '<blockquote expandable><code>KEY</code> & {e5}</blockquote>' };
  assert.equal(styledText(body, 'sendMessage'), true);
  assert.equal(styledText({ ...body, parse_mode: 'HTML' }, 'sendMessage'), false);
  assert.equal(styledText({ text: 'plain 5 < 6' }, 'sendMessage'), false);
  const { rich, plain } = tokenBodies(body, new Map([[5, { id: '77', fallback: '🔥' }]]));
  assert.equal(rich.parse_mode, 'HTML');
  assert.equal(rich.text, '<blockquote expandable><code>KEY</code> &amp; <tg-emoji emoji-id="77">🔥</tg-emoji></blockquote>');
  assert.equal(plain.text, 'KEY & 🔥');
  assert.equal(plain.parse_mode, undefined);
});

test("a customer's name or a key never starts a style of its own", () => {
  assert.equal(plainValue('<b>Raj</b>'), '＜b>Raj＜/b>');
  assert.equal(plainValue('A<B & C'), 'A<B & C');
  const notice = renderNotice('<u>{name}</u> got <code>{masked_key}</code>', { name: '<tg-spoiler>x', masked_key: '***D35' });
  assert.equal(richHtml(notice), '<u>＜tg-spoiler&gt;x</u> got <code>***D35</code>');
  assert.equal(screenText({ text: '<blockquote>{name}</blockquote>' }, { name: '<b>x' }), '<blockquote>&lt;b&gt;x</blockquote>');
});

test('an alert line that is left out still opens and closes the style it carried', () => {
  const text = '<blockquote expandable>🛡 Guild: {guild_id}\n🔑 Key: <code>{key}</code>\n📝 {reason}</blockquote>\nEnd';
  assert.equal(renderAlert(text, { guild_id: '', key: 'K1', reason: '' }), '<blockquote expandable>🔑 Key: <code>K1</code>\n</blockquote>End');
  assert.equal(richHtml(renderAlert(text, { guild_id: '', key: 'K1', reason: '' })), '<blockquote expandable>🔑 Key: <code>K1</code>\n</blockquote>End');
  assert.equal(renderAlert('A\nB {x}</b>', { x: '' }), 'A</b>');
});
