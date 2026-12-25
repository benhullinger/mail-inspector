'use strict';
/*
 * Tests that need a real page: `node tests/browser.js [words in a test's name]`
 * Needs Playwright with Chromium (`npm install --no-save playwright && npx playwright install chromium`).
 *
 * The main one makes a single change to an email, one at a time, and checks that Compare
 * reports it, or stays quiet when there's nothing to see.
 */
const assert = require('assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const F = require('./fixtures.js');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.error('These tests need Playwright. See the top of tests/browser.js.'); process.exit(1); }

const EMAIL = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Autumn offer</title><style>
body{margin:0} .copy{font:16px/24px Arial;color:#222222} .btn{background:#7A4B2A;color:#ffffff} .only-phone{display:none}
@media (max-width:600px){.only-phone{display:block!important} .copy{font-size:18px}}
</style></head><body><div style="display:none;max-height:0">Three new roasts, 20% off this week</div>
<table role="presentation" width="100%"><tr><td align="center" bgcolor="#F4EFE8"><table role="presentation" width="600">
<tr><td style="padding:20px"><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Lumen Coffee" width="160"></td></tr>
<tr><td style="padding:0 20px"><img src="https://cdn.example.com/hero.jpg" alt="Three bags of coffee" width="560"></td></tr>
<tr><td class="copy" style="padding:20px"><h1 style="margin:0;font-size:30px">Autumn blends are here</h1>
<p style="margin:0 0 20px">Three new roasts for colder mornings. Save 20% on your first bag<sup>1</sup> with code <b>AUTUMN20</b> until Friday.</p>
<p>Ask your roaster about our <a href="https://lumen.example/subscribe">weekly subscription</a> at any store.</p>
<a href="https://lumen.example/shop?utm_campaign=autumn" class="btn" style="padding:12px 22px">Shop the blends</a></td></tr>
<tr><td><img src="https://cdn.example.com/left.jpg" alt="Beans" width="280"><img src="https://cdn.example.com/right.jpg" alt="Grinder" width="280"></td></tr>
<tr><td height="24" style="font-size:0">&nbsp;</td></tr>
<tr><td class="copy"><ul><li>Free delivery over $25</li><li>Roasted every Monday</li></ul><p class="only-phone">Tap to call the store</p>
<p>First line of the address<br>Second line of the address</p></td></tr>
<tr><td class="copy" style="font-size:12px"><sup>1</sup> New customers only. Ends Friday, October 30.<br><a href="https://lumen.example/unsubscribe">Unsubscribe</a></td></tr>
</table></td></tr></table></body></html>`;

// Each edit: [what it does, the text to replace, its replacement, …more pairs]. A function works too.
const both = (from, to) => [s => s.replace('<ul>', () => from + '<ul>'), s => s.replace('<ul>', () => to + '<ul>')]; // something extra, different in each version
const HERO = /<tr><td style="padding:0 20px"><img[^>]*><\/td><\/tr>\n/, ASK = /<p>Ask your[\s\S]*?<\/p>/;
const SEEN = [
  ['a word', 'colder mornings', 'cold mornings'], ['a full stop removed', 'until Friday.', 'until Friday'], ['capitals', 'Shop the blends', 'SHOP THE BLENDS'], ['a number', 'Save 20%', 'Save 25%'],
  ['a footnote number', '<sup>1</sup> with', '<sup>2</sup> with'], ['the title', '<title>Autumn offer', '<title>Fall offer'], ['the preheader', '20% off this week', '25% off this week'],
  ['a space before a full stop', 'until Friday.', 'until Friday .'], ['a space lost', 'mornings. Save', 'mornings.Save'], ['a word moved in its sentence', 'Three new roasts for colder', 'Three roasts for new colder'],
  ['an emoji', 'Shop the blends</a>', 'Shop the blends ☕</a>'], ['a template tag', 'Three new roasts for', '{{first_name}}, three new roasts for'],
  ['bold', 'colder mornings', '<b>colder</b> mornings'], ['bold removed', '<b>AUTUMN20</b>', 'AUTUMN20'], ['bold by style', 'any store', '<span style="font-weight:700">any store</span>'], ['italics', 'Three new roasts for', 'Three <em>new</em> roasts for'],
  ['underline', 'any store', '<u>any store</u>'], ['struck out', 'any store', '<s>any store</s>'], ['superscript removed', '<sup>1</sup> New', '1 New'], ['a colored word', 'any store', '<span style="color:#C00000">any store</span>'],
  ['a word with a class', 'any store', '<span class="btn">any store</span>'], ['a heading’s level', '<h1 ', '<h3 ', '</h1>', '</h3>'], ['a heading made a paragraph', '<h1 ', '<p ', '</h1>', '</p>'], ['bullets made numbers', '<ul>', '<ol>', '</ul>', '</ol>'],
  ['a line break added', 'about our <a', 'about our<br><a'], ['a line break removed', 'First line of the address<br>', 'First line of the address '], ['a double line break', 'address<br>Second', 'address<br><br>Second'],
  ['a paragraph split', 'mornings. Save', 'mornings.</p><p style="margin:0 0 20px">Save'], ['paragraphs joined', 'until Friday.</p>\n<p>Ask', 'until Friday. Ask'], ['a paragraph made a div', '<p>Ask your', '<div>Ask your', 'any store.</p>', 'any store.</div>'],
  ['cells joined', ...both('<table><tr><td>Mon to Fri</td><td>8 to 6</td></tr></table>', '<table><tr><td>Mon to Fri 8 to 6</td></tr></table>')], ['cells swapped', ...both('<table><tr><td>Monday to Friday</td><td>Saturday mornings</td></tr></table>', '<table><tr><td>Saturday mornings</td><td>Monday to Friday</td></tr></table>')],
  ['a divider added', '<ul>', '<hr><ul>'], ['text centered', '<ul>', '<div align="center"><ul>'], ['a box around a paragraph', '<p>Ask your', '<table bgcolor="#FFEEDD" cellpadding="10"><tr><td><p>Ask your', 'any store.</p>', 'any store.</p></td></tr></table>'],
  ['a color', 'font-size:30px', 'font-size:30px;color:#C00000'], ['a font size', 'font-size:30px', 'font-size:34px'], ['a background color', '#F4EFE8', '#FFFFFF'], ['the page’s background', '<body>', '<body bgcolor="#EEEEEE">'], ['alignment', 'align="center"', 'align="left"'],
  ['padding', 'padding:12px 22px', 'padding:14px 28px'], ['a width attribute under a style', ...[600, 640].map(w => s => s.replace('width="600">', `width="${w}" style="width:100%">`))], ['a spacer’s height', 'height="24"', 'height="40"'], ['a spacer removed', /<tr><td height="24"[\s\S]*?<\/tr>\n/, ''],
  ['a CSS rule', 'color:#222222', 'color:#000000'], ['a CSS rule for phones', '.copy{font-size:18px}', '.copy{font-size:20px}'], ['a CSS rule removed', '.btn{background:#7A4B2A;color:#ffffff} ', ''], ['a CSS rule for dark mode', ...['#eee', '#fff'].map(c => s => s.replace('</style>', `@media (prefers-color-scheme:dark){.copy{color:${c}}}</style>`))],
  ['a web font’s stylesheet', ...['a', 'b'].map(f => s => s.replace('<style>', `<link rel="stylesheet" href="https://fonts.example.com/${f}.css"><style>`))], ['Outlook’s own code', ...both('<!--[if mso]><table width="600"><![endif]-->', '<!--[if mso]><table width="640"><![endif]-->')],
  ['an image’s address', 'hero.jpg', 'hero-v2.jpg'], ['alt text', 'alt="Beans"', 'alt="Coffee beans"'], ['alt text removed', ' alt="Beans"', ''], ['an image’s width', 'width="560"', 'width="600"'], ['an image removed', HERO, ''], ['an image inside the HTML', 'AAAIBRAA7', 'AAAICRAEAOw=='],
  ['images swapped', /(<img src="[^"]*left[^>]*>)(<img src="[^"]*right[^>]*>)/, '$2$1'], ['an image moved below the text', s => s.replace(HERO, '').replace('<tr><td height="24"', HERO.exec(s)[0] + '<tr><td height="24"')], ['an image’s style', 'alt="Beans"', 'alt="Beans" style="border-radius:8px"'],
  ['an image made a background', /<td style="padding:0 20px"><img src="([^"]*)"[^>]*>/, '<td style="padding:0 20px;background:url($1)">'], ['a video', ...both('<video src="https://cdn.example.com/a.mp4"></video>', '<video src="https://cdn.example.com/b.mp4"></video>')],
  ['a link’s address', '/subscribe"', '/subscription"'], ['a campaign code', 'campaign=autumn', 'campaign=fall'], ['a link removed', /<a href="[^"]*subscribe">(weekly subscription)<\/a>/, '$1'], ['a link added', 'any store', '<a href="https://lumen.example/stores">any store</a>'],
  ['a link moved to other words', /(<a href="[^"]*subscribe">)weekly subscription<\/a> at any store/, 'weekly subscription at $1any store</a>'], ['a link’s style', '/subscribe"', '/subscribe" style="color:#C00000"'],
  ['an image’s link', ...['shop', 'sale'].map(p => s => s.replace(/<img src="[^"]*hero[^>]*>/, m => `<a href="https://lumen.example/${p}">${m}</a>`))],
  ['a paragraph hidden', '<p>Ask your', '<p style="display:none">Ask your'], ['a paragraph hidden on computers', '<p>Ask your', '<p class="only-phone">Ask your'], ['phone-only text shown everywhere', '<p class="only-phone">', '<p>'], ['an image hidden', 'alt="Beans"', 'alt="Beans" style="display:none"'], ['the preheader shown', 'display:none;max-height:0', 'color:#222222'],
  ['a paragraph removed', ASK, ''], ['a paragraph repeated', ASK, '$&$&'], ['a paragraph moved', s => s.replace(ASK, '').replace('<ul>', ASK.exec(s)[0] + '<ul>')], ['list items swapped', /(<li>Free[^<]*<\/li>)(<li>Roasted[^<]*<\/li>)/, '$2$1'], ['the last line removed', /<br><a href="[^"]*unsubscribe">Unsubscribe<\/a>/, ''],
];
const UNSEEN = [
  ['b made strong', '<b>AUTUMN20</b>', '<strong>AUTUMN20</strong>'], ['b made a bold span', '<b>AUTUMN20</b>', '<span style="font-weight:bold">AUTUMN20</span>'], ['a color written another way', '#F4EFE8', '#f4efe8'], ['0px for 0', 'margin:0;font', 'margin:0px;font'],
  ['a class no rule uses', '<p>Ask', '<p class="mceText">Ask'], ['a span that does nothing', 'any store', '<span>any store</span>'], ['a soft hyphen', 'subscription', 'sub&shy;scription'], ['a tracking attribute', '/subscribe"', '/subscribe" data-id="7" conversion="true"'],
  ['filler after the preheader', 'this week</div>', 'this week&nbsp;&zwnj;&nbsp;&zwnj;</div>'], ['a comment', '<ul>', '<!-- list --><ul>'], ['line breaks in the code', '<ul><li>', '<ul>\n      <li>'], ['a no-break space', 'Save 20%', 'Save&nbsp;20%'], ['a letter written as code', '$25', '&#36;25'],
];
function versions([name, ...how]) {
  if (typeof how[0] === 'function') return [how.length > 1 ? how[0](EMAIL) : EMAIL, how[how.length - 1](EMAIL)];
  let after = EMAIL;
  for (let i = 0; i < how.length; i += 2) {
    const next = after.replace(how[i], typeof how[i] === 'string' ? () => how[i + 1] : how[i + 1]);
    assert.notEqual(next, after, `${name}: nothing to replace`);
    after = next;
  }
  return [EMAIL, after];
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const file = (name, data) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(data) });
const summary = (page, a, b) => page.evaluate(([x, y]) => {
  const side = html => { const msg = Mime.parseHtml(new TextEncoder().encode(html), 'x.html'), a = Inspect.analyze(msg); return Compare.read(msg, a, [], () => null, u => String(u.length)); };
  return Compare.summary(Compare.diff(side(x), side(y)), 'A', 'B').split('\n').slice(2).join('\n');
}, [a, b]);
const add = async (page, name, data) => { await page.setInputFiles('#file-input', file(name, data)); await page.waitForFunction(n => [...document.querySelectorAll('.item')].some(i => i.textContent.includes(n)), name.replace(/\.\w+$/, '')); };

for (const c of SEEN) test('reported: ' + c[0], async page => { const s = await summary(page, ...versions(c)); assert.ok(s && !/^(No differences|The words, links)/.test(s), s); });
for (const c of UNSEEN) test('nothing to report: ' + c[0], async page => assert.match(await summary(page, ...versions(c)), /^(No differences|The words, links)/));

test('Compare: every change on the list lights up in the email', async page => {
  let after = EMAIL;
  for (const name of ['a number', 'bold', 'bold removed', 'a heading’s level', 'images swapped', 'a link moved to other words', 'padding', 'the page’s background', 'phone-only text shown everywhere', 'a line break removed']) {
    const [, ...how] = SEEN.find(c => c[0] === name);
    for (let i = 0; i < how.length; i += 2) after = after.replace(how[i], how[i + 1]);
  }
  await add(page, 'Lumen_R1.html', EMAIL);
  await add(page, 'Lumen_R2.html', after);
  await page.click('#tab-compare');
  await page.waitForFunction(() => [...document.querySelectorAll('.cv-frame')].filter(f => f.contentDocument && f.contentDocument.querySelector('mi-mark')).length === 2);
  assert.match(await page.innerText('.cv-cap >> nth=0'), /R1/, 'the older one comes first');
  const dark = await page.evaluate(() => [...document.querySelectorAll('.cv-card')].filter(card => {
    card.click();
    return ![...document.querySelectorAll('.cv-frame')].some(f => [...f.contentDocument.querySelectorAll('[data-mi-on]')].some(el => el.getClientRects().length));
  }).map(card => card.innerText));
  assert.deepEqual(dark, []);
  const marked = await page.evaluate(() => [...document.querySelectorAll('.cv-frame')].map(f => [...f.contentDocument.querySelectorAll('mi-mark')].map(m => m.dataset.mi + ' ' + m.textContent)));
  assert.ok(marked[0].includes('del 20%') && marked[1].includes('add 25%') && marked[1].includes('fmt colder'), JSON.stringify(marked));
});
test('a zip’s images, stylesheet and web font load in the preview, and what’s missing is named', async page => {
  await add(page, 'Autumn.zip', F.emailBundleZip());
  const frame = await (await page.waitForSelector('iframe[srcdoc]')).contentFrame();
  await frame.waitForFunction(() => { const i = document.querySelector('img[alt="Lumen Coffee"]'); return i && i.naturalWidth === 160; });
  assert.equal(await frame.evaluate(() => [...document.images].filter(i => i.naturalWidth > 1).length), 3);
  assert.match(await page.innerText('#pane-preview'), /1 file is missing from the zip/);
});
test('MJML-style blocks with font-size:0 around them don’t count as hidden', async page => {
  const s = await page.evaluate(() => {
    const doc = new DOMParser().parseFromString('<div style="font-size:0"><div style="font-size:13px">Shown</div><span>Spacer</span></div><div style="display:none">Pre</div><p class="a">Phone</p><style>.a{display:none}@media(max-width:480px){.a{display:block}}</style>', 'text/html');
    const vis = Inspect.visibility(doc);
    return Compare.textBlocks(doc, vis).map(b => [b.words[0].s, b.hidden]);
  });
  assert.deepEqual(s, [['Shown', ''], ['Spacer', 'hidden'], ['Pre', 'hidden'], ['Phone', 'some']]);
});
test('the source and the preview have the same words and elements, even with odd markup', async page => {
  const html = `<svg><title>Logo</title><style>.a{fill:red}</style><script>1</script><text>Drawn</text></svg><p>After</p><form action="x"><input name="a"><button>Go</button></form><iframe src="https://x.example"></iframe>
    <object data="a.swf"><p>Fallback</p></object><noscript><p>No script</p></noscript><video><source src="a.mp4"></video><script>1</script><a href="javascript:1">x</a><base href="https://z.example/"><meta http-equiv="refresh" content="1">
    <template><p>tpl</p></template><math><mi>y</mi></math><marquee>move</marquee><details><summary>s</summary>d</details><textarea>t</textarea><select><option>o</option></select><td background="a.png">cell</td><p>End</p>`;
  const [words, same] = await page.evaluate(html => {
    const parse = s => new DOMParser().parseFromString(s, 'text/html');
    const docs = [parse(html), parse(Inspect.renderDoc(html, { scheme: 'light', images: true, resolve: () => null, stylesheet: () => '' }))];
    const look = doc => [Compare.textBlocks(doc, Inspect.visibility(doc)).map(b => b.words.map(w => w.s).join(' ')), ...['any', 'link', 'image', 'bg'].map(k => Inspect.elementsOf[k](doc).map(e => e.nodeName))];
    const [a, b] = docs.map(look);
    return [a[0], JSON.stringify(a) === JSON.stringify(b)];
  }, html);
  assert.deepEqual(words.slice(0, 2), ['Drawn', 'After'], 'an <svg>’s title, styles and scripts aren’t words');
  assert.ok(same);
});
test('nothing in an email can run', async page => {
  await add(page, 'hostile.html', `<title>Hostile</title><p>Hello</p><script>top.ran=1</script><img src="x" onerror="top.ran=2"><svg onload="top.ran=3"><script>top.ran=4</script></svg><a id="l" href="javascript:top.ran=5">x</a>
    <iframe srcdoc="<script>top.top.ran=6<\/script>"></iframe><meta http-equiv="refresh" content="0;url=javascript:top.ran=7"><form action="https://x.example"><button id="b">Go</button></form><body onload="top.ran=8">`);
  const frame = await (await page.waitForSelector('iframe[srcdoc]')).contentFrame();
  await frame.waitForSelector('#l');
  await frame.click('#l', { force: true }).catch(() => {});
  await frame.click('#b', { force: true, timeout: 1000 }).catch(() => {});
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.ran), undefined);
  assert.equal(frame.url(), 'about:srcdoc', 'still the email');
  assert.equal(await frame.evaluate(() => document.querySelectorAll('script, meta[http-equiv="refresh"], [onerror], [onload]').length), 0);
});
test('clicking links: #name jumps there, and ones that lead nowhere say so', async page => {
  await add(page, 'Links.html', `<title>Links</title><a id="a" href="#offer">Offer</a> <a id="b" href="#">Shop</a> <a id="c" href="www.example.com">Site</a> <a id="d" href="{{unsubscribe_url}}">Unsubscribe</a> <a id="e" href="#gone">Gone</a><div style="height:3000px"></div><h2 id="offer">Offer</h2>`);
  const frame = await (await page.waitForSelector('iframe[srcdoc]')).contentFrame();
  const says = async id => { await frame.click('#' + id); return page.innerText('#toast'); };
  assert.match(await says('b'), /doesn’t go anywhere/);
  assert.match(await says('c'), /needs https:\/\/ in front/);
  assert.match(await says('d'), /template tag/);
  assert.match(await says('e'), /nothing in the email has that name/);
  await frame.click('#a');
  await page.waitForFunction(() => {
    const f = document.querySelector('#frame'), y = f.getBoundingClientRect().top + f.contentDocument.getElementById('offer').getBoundingClientRect().top;
    return y > 0 && y < innerHeight;
  });
  assert.equal(frame.url(), 'about:srcdoc', 'still the email');
});

(async () => {
  const only = process.argv.slice(2).join(' '), browser = await chromium.launch();
  let failed = 0, ran = 0;
  const open = async () => {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    await page.route(/^https?:/, r => r.abort()); // nothing here should need the network
    await page.goto(pathToFileURL(path.join(__dirname, '..', 'index.html')).href);
    await page.waitForSelector('.item');
    return page;
  };
  const shared = await open();
  for (const [name, fn] of tests) {
    if (!name.includes(only)) continue;
    ran++;
    const page = /^(reported|nothing to report)/.test(name) ? shared : await open();
    try { await fn(page); assert.deepEqual(page.errors, []); console.log('  ✓ ' + name); } catch (err) { failed++; page.errors = []; console.log('  ✗ ' + name + '\n      ' + String(err.message).split('\n').join('\n      ')); }
    if (page !== shared) await page.context().close();
  }
  await browser.close();
  console.log(`\n${ran - failed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
