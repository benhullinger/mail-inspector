'use strict';
/*
 * Parser tests. No dependencies: `node tests/run.js`
 * Each "v1 bug" test is a regression check for a problem in the original single-file version.
 */
const assert = require('assert/strict');
const Mime = require('../js/mime.js');
const Msg = require('../js/msg.js');
const Inspect = require('../js/inspect.js');
const F = require('./fixtures.js');
const { compressRtf, latin1 } = require('./lib/msg-builder.js');

const enc = new TextEncoder();
const eml = s => Mime.parseEml(enc.encode(s.replace(/\n/g, '\r\n')));
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { failed++; console.log('  ✗ ' + name + '\n      ' + String(err.message).split('\n').join('\n      ')); }
}
const hex = s => Uint8Array.from(s.trim().split(/\s+/), h => parseInt(h, 16));
const ascii = u8 => Buffer.from(u8).toString('latin1');

console.log('\nHeaders');
test('RFC 2047: B + Q words, emoji, multibyte char split across two words (v1 bug)', () => {
  const m = Mime.parseEml(F.newsletterEml());
  assert.equal(m.subject, 'Menu de noël 🎄 — réservez');
});
test('RFC 2047 encoded display name', () => {
  const m = Mime.parseEml(F.newsletterEml());
  assert.deepEqual(m.from, [{ name: 'Café Olé', address: 'news@example.org' }]);
});
test('address list with a quoted comma', () => {
  const m = Mime.parseEml(F.newsletterEml());
  assert.deepEqual(m.to, [{ name: 'Doe, Jane', address: 'jane@example.net' }, { name: '', address: 'bob@example.net' }]);
});
test('encoded name containing a comma is not split', () => {
  assert.deepEqual(Mime.parseAddresses('=?utf-8?Q?Ortiz=2C_Lee?= <lee@x.test>, a@b.test'),
    [{ name: 'Ortiz, Lee', address: 'lee@x.test' }, { name: '', address: 'a@b.test' }]);
});
test('group syntax keeps members', () => {
  assert.deepEqual(Mime.parseAddresses('Team: a@x.test, "B" <b@x.test>;'),
    [{ name: '', address: 'a@x.test' }, { name: 'B', address: 'b@x.test' }]);
  assert.deepEqual(Mime.parseAddresses('undisclosed-recipients:;'), [{ name: 'undisclosed-recipients', address: '' }]);
});
test('raw UTF-8 header bytes (RFC 6532)', () => {
  const m = eml('Subject: Grüße aus Köln\nFrom: a@b.test\n\nhi');
  assert.equal(m.subject, 'Grüße aus Köln');
});
test('folded headers and Date with comment', () => {
  const m = eml('Subject: one\n two\nDate: Tue, 10 Nov 2026 08:00:00 -0600 (CST)\n\nx');
  assert.equal(m.subject, 'one two');
  assert.equal(m.date, '2026-11-10T14:00:00.000Z');
});
test('RFC 2231 filename with charset and percent-encoding', () => {
  const m = Mime.parseEml(F.newsletterEml());
  assert.ok(m.attachments.some(a => a.name === 'menú décembre.pdf'), m.attachments.map(a => a.name).join(', '));
});
test('RFC 2231 continuations', () => {
  const p = Mime.parseStructured("attachment; filename*0*=UTF-8''%E2%82%AC; filename*1=\" report.txt\"");
  assert.equal(p.params.filename, '€ report.txt');
});

console.log('\nBodies');
test('8-bit UTF-8 HTML part is not mangled (v1 bug)', () => {
  const m = Mime.parseEml(F.newsletterEml());
  assert.match(m.html, /Crème brûlée — “quoted” ✓/);
});
test('quoted-printable: UTF-8 bytes and soft line breaks', () => {
  const m = Mime.parseEml(F.newsletterEml());
  assert.equal(m.text.trim(), 'Café Olé — the winter menu is here. \r\nSoft break joined.');
});
test('preamble with a blank line is ignored', () => {
  const m = Mime.parseEml(F.newsletterEml());
  assert.doesNotMatch(m.text, /multi-part message/);
});
test('multipart/related image keeps its Content-ID', () => {
  const m = Mime.parseEml(F.newsletterEml());
  const logo = m.attachments.find(a => a.contentId === 'logo@example.org');
  assert.ok(logo && logo.inline && logo.mime === 'image/png' && logo.data[1] === 0x50);
});
test('message/rfc822 attachment is named from its subject', () => {
  const m = Mime.parseEml(F.newsletterEml());
  const fwd = m.attachments.find(a => a.isMessage);
  assert.equal(fwd.name, 'Fwd Original note.eml');
  assert.match(Mime.parseEml(fwd.data).text, /Forwarded body/);
});
test('base64 HTML in ISO-8859-1', () => {
  const body = Buffer.from(Uint8Array.of(0x3c, 0x70, 0x3e, 0x63, 0x61, 0x66, 0xe9, 0x3c, 0x2f, 0x70, 0x3e)).toString('base64');
  const m = eml(`Content-Type: text/html; charset=iso-8859-1\nContent-Transfer-Encoding: base64\n\n${body}\n`);
  assert.equal(m.html, '<p>café</p>');
});
test('mislabelled us-ascii part that is really UTF-8', () => {
  const m = eml('Content-Type: text/plain; charset=us-ascii\n\nnaïve café');
  assert.equal(m.text, 'naïve café');
});
test('missing closing boundary still yields the last part', () => {
  const m = eml('Content-Type: multipart/alternative; boundary=b\n\n--b\nContent-Type: text/plain\n\nplain\n--b\nContent-Type: text/html\n\n<b>rich</b>\n');
  assert.equal(m.text, 'plain');
  assert.equal(m.html.trim(), '<b>rich</b>');
});
test('LF-only line endings', () => {
  const m = Mime.parseEml(enc.encode('Subject: lf\nContent-Type: multipart/mixed; boundary="x"\n\n--x\nContent-Type: text/plain\n\nbody\n--x--\n'));
  assert.equal(m.subject, 'lf');
  assert.equal(m.text, 'body');
});
test('plain .html file: title becomes subject, meta charset respected', () => {
  const bytes = Uint8Array.from([...latin1('<html><head><meta charset="windows-1252"><title>Spring &amp; Summer</title></head><body>caf'), 0xe9]);
  const m = Mime.parseHtml(bytes, 'promo.html');
  assert.equal(m.subject, 'Spring & Summer');
  assert.match(m.html, /café$/);
});
test('sniffing: msg / eml / html regardless of extension', () => {
  assert.equal(Mime.sniff(F.outlookHtmlMsg(), 'x.eml'), 'msg');
  assert.equal(Mime.sniff(enc.encode('<!doctype html><p>x'), 'x.eml'), 'html');
  assert.equal(Mime.sniff(enc.encode('From: a@b\r\nSubject: x\r\n\r\nhi'), 'x.txt'), 'eml');
  assert.equal(Mime.sniff(enc.encode('﻿<html>'), 'x'), 'html');
});

console.log('\nCompressed RTF');
test('pre-loaded dictionary is 207 bytes', () => assert.equal(Msg.RTF_PREBUF.length, 207));
test('[MS-OXRTFCP] example: simple compressed RTF', () => {
  const r = Msg.decompressRtf(hex(`2d 00 00 00 2b 00 00 00 4c 5a 46 75 f1 c5 c7 a7 03 00 0a 00 72 63 70 67 31 32 35 42 32 0a f3 20
    68 65 6c 09 00 20 62 77 05 b0 6c 64 7d 0a 80 0f a0`));
  assert.equal(ascii(r.data), '{\\rtf1\\ansi\\ansicpg1252\\pard hello world}\r\n');
  assert.ok(r.crcOk, 'CRC');
});
test('[MS-OXRTFCP] example: run that wraps the dictionary', () => {
  const r = Msg.decompressRtf(hex('1a 00 00 00 1c 00 00 00 4c 5a 46 75 e2 d4 4b 51 41 00 04 20 57 58 59 5a 0d 6e 7d 01 0e b0'));
  assert.equal(ascii(r.data), '{\\rtf1 WXYZWXYZWXYZWXYZWXYZ}');
  assert.ok(r.crcOk, 'CRC');
});
test('round trip through the reference compressor', () => {
  const src = F.ENCAPSULATED_RTF;
  const r = Msg.decompressRtf(compressRtf(latin1(src)));
  assert.equal(ascii(r.data), src);
  assert.ok(r.crcOk);
});
test('"MELA" (stored, uncompressed) variant', () => {
  const body = latin1('{\\rtf1 plain}');
  const u = new Uint8Array(16 + body.length);
  const dv = new DataView(u.buffer);
  dv.setUint32(0, body.length + 12, true); dv.setUint32(4, body.length, true); dv.setUint32(8, 0x414c454d, true);
  u.set(body, 16);
  assert.equal(ascii(Msg.decompressRtf(u).data), '{\\rtf1 plain}');
});
test('HTML de-encapsulation (\\fromhtml1, \\htmlrtf, \\htmltag, \\u, \\\'hh)', () => {
  const out = Msg.rtfToBody(latin1(F.ENCAPSULATED_RTF)).html;
  assert.equal(out, '<html><head>\r\n<style>p { color: #333; }</style></head><body lang="EN-US"><div>' +
    '<p>Café lunch — Friday&nbsp;at noon</p><a href="https://example.com/order">Order here</a></div></body></html>');
});
test('native RTF → plain text', () => {
  const t = Msg.rtfToBody(latin1('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 Hello \\b bold\\b0\\par Second line\\tab x \\u8364? done}')).text;
  assert.equal(t, 'Hello bold\nSecond line\tx € done');
});

console.log('\nOutlook .msg');
test('sender reads name + address, not the address type (v1 bug: showed "<SMTP>")', () => {
  const m = Msg.parse(F.outlookHtmlMsg());
  assert.deepEqual(m.from, [{ name: 'Dana Whitfield', address: 'dana@contoso.example' }]);
});
test('recipients from recipient storages, SMTP preferred over Exchange DN', () => {
  const m = Msg.parse(F.outlookHtmlMsg());
  assert.deepEqual(m.to.map(a => a.address), ['sam@fabrikam.example', 'priya@fabrikam.example']);
  assert.deepEqual(m.cc, [{ name: 'Ops Team', address: 'ops@contoso.example' }]);
});
test('PR_HTML decoded with PR_INTERNET_CPID (v1 bug: forced UTF-8)', () => {
  const m = Msg.parse(F.outlookHtmlMsg());
  assert.match(m.html, /Hi all — the café budget/);
});
test('attachments are found (v1 bug: wrong storage name, never matched)', () => {
  const m = Msg.parse(F.outlookHtmlMsg());
  assert.deepEqual(m.attachments.map(a => a.name), ['image001.png', 'Budget FY27.xlsx', 'Re: travel policy.msg']);
  const img = m.attachments[0];
  assert.equal(img.contentId, 'image001.png@01DB3A2C.5F0E1D40');
  assert.ok(img.inline);
  assert.equal(img.data.length, F.png().length);
});
test('embedded message attachment is parsed', () => {
  const m = Msg.parse(F.outlookHtmlMsg());
  const sub = m.attachments[2].message;
  assert.equal(sub.subject, 'Re: travel policy');
  assert.equal(sub.from[0].address, 'lee@contoso.example');
  assert.equal(sub.text, 'Approved — thanks.');
  assert.equal(sub.date, '2026-11-12T09:15:00.000Z');
});
test('date, subject, transport headers', () => {
  const m = Msg.parse(F.outlookHtmlMsg());
  assert.equal(m.subject, 'Q4 budget review — final');
  assert.equal(m.date, '2026-11-16T14:02:00.000Z');
  assert.ok(m.headers.some(h => h.name === 'Authentication-Results'));
});
test('HTML recovered from compressed RTF when PR_HTML is absent', () => {
  const m = Msg.parse(F.outlookRtfMsg());
  assert.match(m.html, /<p>Café lunch — Friday&nbsp;at noon<\/p>/);
  assert.match(m.notes.join(' '), /compressed RTF/);
});
test('not a .msg file → clear error', () => {
  assert.throws(() => Msg.parse(enc.encode('hello world'.repeat(60))), /not an Outlook \.msg/);
});

console.log('\nHeader analysis');
test('authentication results and delivery path', () => {
  const m = Mime.parseEml(F.newsletterEml());
  const h = Inspect.headerInfo(m.headers);
  assert.equal(h.auth.spf.result, 'pass');
  assert.equal(h.auth.dkim.result, 'pass');
  assert.equal(h.auth.dmarc.result, 'fail');
  assert.equal(h.hops.length, 2);
  assert.equal(h.hops[0].from, 'app.example.org');
  assert.equal(h.hops[1].by, 'mx.example.net');
  assert.equal(h.hops[1].delay, 4);
});
test('source highlighter keeps one line per source line and escapes HTML', () => {
  const lines = Inspect.highlightHtml('<a href="x">\n<!-- c\nd -->&<script>');
  assert.equal(lines.length, 3);
  assert.ok(!/<script>/.test(lines.join('')));
});

console.log('\nZip files and HTML bundles');
const zlib = require('zlib');
const Zip = require('../js/zip.js');
const { zip: makeZip } = require('./lib/zip-writer.js');
const seeded = (n, seed = 7) => { const b = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
const words = n => enc.encode(Array.from({ length: n }, (_, i) => ['table', 'td', 'style', 'width', 'email', 'preview', 'image'][(i * 7 + (i >> 3)) % 7]).join(' '));

test('DEFLATE matches zlib: stored, fixed and dynamic blocks, long matches', () => {
  const inputs = [new Uint8Array(0), enc.encode('a'), words(20000), seeded(70000), new Uint8Array(100000).fill(65)];
  const settings = [{ level: 0 }, { level: 1 }, { level: 9 }, { level: 6, strategy: zlib.constants.Z_FIXED }, { level: 6, strategy: zlib.constants.Z_HUFFMAN_ONLY }];
  for (const input of inputs) for (const o of settings) {
    const out = Zip.inflateRaw(new Uint8Array(zlib.deflateRawSync(input, o)), 0);
    assert.ok(Buffer.from(out).equals(Buffer.from(input)), `${input.length} bytes, ${JSON.stringify(o)}`);
  }
});
test('damaged DEFLATE data throws instead of returning garbage silently', () => {
  const comp = zlib.deflateRawSync(words(3000));
  assert.throws(() => Zip.inflateRaw(new Uint8Array(comp.subarray(0, comp.length >> 1)), 0));
});
test('CRC-32 matches zlib', () => {
  for (const b of [new Uint8Array(0), words(999), seeded(5000)]) assert.equal(Zip.crc32(b), zlib.crc32(b));
});
test('reads UTF-8, unflagged UTF-8 (macOS) and CP437 names', () => {
  const z = Zip.read(makeZip([
    { name: 'café/ñ.png', data: enc.encode('1') },
    { name: 'mac-café.png', data: enc.encode('2'), utf8: false },
    { name: 'dos', nameBytes: Uint8Array.from([0x52, 0x82, 0x73, 0x75, 0x6d, 0x82, 0x2e, 0x70, 0x6e, 0x67]), data: enc.encode('3'), utf8: false },
  ]));
  assert.deepEqual(z.entries.map(e => e.name), ['café/ñ.png', 'mac-café.png', 'Résumé.png']);
  assert.equal(Zip.CP437.length, 128);
});
test('stored entries, data descriptors and data in front of the archive', () => {
  const files = [{ name: 'a.txt', data: words(500), method: 0 }, { name: 'b.txt', data: words(800), descriptor: true }];
  for (const z of [Zip.read(makeZip(files)), Zip.read(makeZip(files, { prefix: 'MZ'.padEnd(700, '\0') }))]) {
    const got = z.entries.map(e => Buffer.from(z.data(e)).toString());
    assert.deepEqual(got, files.map(f => Buffer.from(f.data).toString()));
    assert.ok(z.entries.every(e => e.crcOk));
  }
});
test('build() writes a zip that read() and the checksums agree on', () => {
  const files = [{ name: 'Promo/index.html', data: enc.encode('<p>hi</p>') }, { name: 'Promo/assets/ä.png', data: seeded(300) }];
  const z = Zip.read(Zip.build(files));
  assert.deepEqual(z.entries.map(e => e.name), files.map(f => f.name));
  assert.ok(Buffer.from(z.data(z.entries[1])).equals(Buffer.from(files[1].data)) && z.entries[1].crcOk);
});
test('a file that is not a zip gives a clear error', () => {
  assert.throws(() => Zip.read(enc.encode('From: a@b.test\r\n\r\nhi')), /isn’t a zip/);
});
test('sniffing: zip by magic bytes or extension', () => {
  assert.equal(Mime.sniff(F.emailBundleZip(), 'x.bin'), 'zip');
  assert.equal(Mime.sniff(new Uint8Array([1, 2, 3, 4]), 'promo.ZIP'), 'zip');
});
test('bundle: finds index.html inside a top folder and skips Mac junk', () => {
  const c = Zip.contents(F.emailBundleZip());
  assert.deepEqual(c.pages, ['autumn-blends/index.html']);
  assert.ok(!c.files.some(e => /__MACOSX|DS_Store/.test(e.name)));
});
test('bundle: title becomes the subject, assets become files named relative to the HTML', () => {
  const m = Zip.openBundle(F.emailBundleZip(), 'Autumn handoff.zip');
  assert.equal(m.subject, 'Lumen Coffee — autumn blends');
  assert.equal(m.kind, 'html');
  assert.equal(m.bundle.entry, 'autumn-blends/index.html');
  assert.ok(m.attachments.some(a => a.name === 'assets/img/logo.png' && a.path === 'autumn-blends/assets/img/logo.png' && a.mime === 'image/png'));
  assert.equal(m.attachments.find(a => a.name.endsWith('.woff2')).mime, 'font/woff2');
});
test('bundle: references from HTML, VML, srcset and the stylesheet’s own folder', () => {
  const b = Zip.openBundle(F.emailBundleZip(), 'x.zip').bundle;
  for (const p of ['assets/css/styles.css', 'assets/img/logo.png', 'assets/img/bg.png', 'assets/img/badge.png', 'assets/img/badge@2x.png', 'assets/fonts/lumen-display.woff2', 'assets/img/hero.png']) {
    assert.ok(b.used.includes('autumn-blends/' + p), p);
  }
  assert.ok(/prefers-color-scheme/.test(b.css));
});
test('bundle: missing file, upper/lower case mismatch, unused file; template tags ignored', () => {
  const b = Zip.openBundle(F.emailBundleZip(), 'x.zip').bundle;
  assert.deepEqual(b.missing.map(m => m.ref), ['assets/img/footer-mark.png']);
  assert.deepEqual(b.caseMismatch.map(m => [m.ref, m.actual]), [['assets/img/Hero.PNG', 'assets/img/hero.png']]);
  assert.deepEqual(b.unused, ['assets/img/hero-old.png']);
});
test('bundle paths: ./, ../, %20, query strings and root-relative', () => {
  const find = Zip.finder(['site/index.html', 'site/assets/my logo.png', 'shared/x.png']);
  assert.equal(find('site', './assets/my%20logo.png?v=3#a').index, 1);
  assert.equal(find('site/assets', '../assets/my logo.png').index, 1);
  assert.equal(find('site', '../shared/x.png').index, 2);
  assert.equal(find('site', '/assets/my logo.png').index, 1);
  assert.equal(find('site', 'https://cdn.example.com/x.png'), null);
  assert.equal(find('site', '{{img}}'), null);
});
test('zip with several emails in folders: one page each, scoped to its folder', () => {
  const z = makeZip([
    { name: 'desktop/index.html', data: enc.encode('<title>Desktop</title><img src="img/a.png">') },
    { name: 'desktop/img/a.png', data: F.png() },
    { name: 'mobile/index.html', data: enc.encode('<title>Mobile</title><img src="img/b.png">') },
    { name: 'mobile/img/b.png', data: F.png() },
  ]);
  assert.deepEqual(Zip.contents(z).pages, ['desktop/index.html', 'mobile/index.html']);
  const m = Zip.openBundle(z, 'two.zip', 'mobile/index.html');
  assert.equal(m.subject, 'Mobile');
  assert.deepEqual(m.attachments.map(a => a.name), ['img/b.png']);
  assert.deepEqual(m.bundle.unused, []);
});
test('zip of .eml files is listed as emails, not pages', () => {
  const c = Zip.contents(makeZip([{ name: 'mail/one.eml', data: F.newsletterEml() }, { name: 'two.msg', data: F.outlookRtfMsg() }]));
  assert.deepEqual(c.pages, []);
  assert.deepEqual(c.emails, ['two.msg', 'mail/one.eml']);
});
test('checks: missing, case mismatch and relative-path messages for a bundle', () => {
  const m = Zip.openBundle(F.emailBundleZip(), 'x.zip');
  const img = (i, src) => ({ i, src, alt: 'x', width: 10, height: 10, widthAttr: true, scheme: /^assets/.test(src) ? 'relative' : 'other', pixel: false, hidden: false, link: -1 });
  const a = { hasHtml: true, htmlBytes: 2000, textBytes: 0, preview: { text: 'Hi', hidden: true }, links: [], merge: [], lang: 'en', viewport: true,
    tables: { total: 0, layout: 0, presentation: 0 }, dark: { media: true, outlook: false, meta: '' }, hasPlainText: false, flat: '',
    backgrounds: [], outlook: { links: [], images: [] },
    images: [img(0, 'assets/img/logo.png'), img(1, 'assets/img/footer-mark.png')] };
  const rt = { ready: true, imagesOn: true, images: [{ broken: false }, { broken: true }] };
  const checks = Inspect.buildChecks(a, m, Inspect.headerInfo([]), rt);
  const by = t => checks.find(c => c.title.startsWith(t));
  assert.equal(by('1 file is missing from the zip').level, 'error');
  assert.deepEqual(by('1 file is missing from the zip').refs, ['image:1']);
  assert.equal(by('File names differ').level, 'warn');
  assert.equal(by('2 images use relative paths').level, 'info');
  assert.equal(by('1 file in the zip isn’t used').level, 'info');
  assert.ok(!checks.some(c => /didn’t load/.test(c.title)), 'the missing image is not reported twice');
  // The same HTML opened on its own: relative paths are a warning.
  const alone = Inspect.buildChecks(a, Mime.parseHtml(enc.encode(m.html), 'index.html'), Inspect.headerInfo([]), rt);
  assert.equal(alone.find(c => /relative paths/.test(c.title)).level, 'warn');
});

test('a zip in a zip, .oft templates, and one damaged file that doesn’t stop the rest', () => {
  const page = title => ({ name: 'index.html', data: enc.encode(`<title>${title}</title>`) });
  const r = Zip.unpack(makeZip([
    { name: 'round 1.zip', data: makeZip([page('One')]) },
    { name: 'broken.zip', data: enc.encode('not a zip at all') },
    { name: 'template.oft', data: F.outlookRtfMsg() },
    { name: 'deep/round 2.zip', data: makeZip([{ name: 'inner.zip', data: makeZip([page('Two')]) }]) },
  ]), 'all.zip');
  assert.deepEqual(r.found.map(f => [f.name, f.entry]), [['template.oft', undefined], ['round 1.zip', 'index.html'], ['inner.zip', 'index.html']]);
  assert.deepEqual(r.failed.map(f => f.name), ['broken.zip']);
  assert.equal(Mime.sniff(F.outlookRtfMsg(), 'template.oft'), 'msg');
});
test('emails and zips next to an index.html belong to it', () => {
  const r = Zip.unpack(makeZip([
    { name: 'promo/index.html', data: enc.encode('<title>Promo</title>') },
    { name: 'promo/source/old.eml', data: F.newsletterEml() },
    { name: 'other/note.eml', data: F.newsletterEml() },
  ]), 'x.zip');
  assert.deepEqual(r.found.map(f => f.entry || f.name), ['promo/index.html', 'note.eml']);
});
test('stylesheets that import stylesheets, and files only named in a comment', () => {
  const b = Zip.openBundle(makeZip([
    { name: 'index.html', data: enc.encode('<link rel="stylesheet" href="css/a.css"><!-- <img src="img/old.png"> --><!--[if mso]><v:fill src="img/bg.png"/><![endif]-->') },
    { name: 'css/a.css', data: enc.encode('@import "more/b.css"; p { color: red }') },
    { name: 'css/more/b.css', data: enc.encode('/* url(../nope.png) */ p { background: url("../../img/dot.png") }') },
    { name: 'img/dot.png', data: F.png() }, { name: 'img/bg.png', data: F.png() },
  ]), 'x.zip').bundle;
  assert.deepEqual(b.missing, []);
  assert.deepEqual(b.used.sort(), ['css/a.css', 'css/more/b.css', 'img/bg.png', 'img/dot.png']);
});

console.log('\nLinks, template tags and CSS');
const Refs = require('../js/refs.js');
test('links that work, and what they are', () => {
  const kinds = {
    'https://example.com/a?b=1#c': 'https', 'http://example.com': 'http', '#top': 'anchor', '#': 'empty', '': 'empty', 'mailto:a@b.example?subject=Hi': 'mailto',
    'tel:+1 555 123 4567': 'tel', 'webcal://example.com/x.ics': 'other', 'javascript:void(0)': 'script',
    '{{unsubscribe_url}}': 'template', '%%view_email_url%%': 'template', '*|UNSUB|*': 'template', 'https://example.com/?id={{id}}': 'https', 'https://{{domain}}/x': 'https',
  };
  for (const [href, kind] of Object.entries(kinds)) assert.deepEqual([Refs.linkInfo(href).kind, Refs.linkInfo(href).problem], [kind, null], href);
});
test('links that can’t work, and why', () => {
  const codes = {
    'www.example.com': 'scheme', 'example.com/shop': 'scheme', '//example.com': 'scheme', 'htps://example.com': 'typo', 'https//example.com': 'typo', 'https:/example.com': 'typo',
    'https://https://example.com': 'typo', 'https://exam ple.com': 'invalid', 'https://example': 'invalid', 'http://localhost:8080/a': 'local', 'file:///C:/a.html': 'local', 'C:\\Users\\a.html': 'local',
    'sales@example.com': 'mailto', 'mailto:sales': 'mailto', '555-123-4567': 'tel', 'TBD': 'placeholder', 'undefined': 'placeholder', 'Insert link here': 'placeholder', 'shop/index.html': 'relative',
  };
  for (const [href, code] of Object.entries(codes)) assert.equal((Refs.linkInfo(href).problem || {}).code, code, href);
});
test('template tags of the big platforms, and placeholders typed into copy', () => {
  for (const t of ['{{first_name}}', '{{${first_name}}}', '*|FNAME|*', '%%First Name%%', '<%= name %>', '{% if vip %}', '{!Contact.Name}', '[[firstname]]', '$FIRST_NAME$', '[First Name]']) assert.deepEqual(Refs.tagsIn(`Hi ${t}, hello`), [t]);
  assert.deepEqual(Refs.tagsIn('Save 20% on 50% of it. $5 [sic] {x}'), []);
});
test('CSS: comments, strings, nested rules and !important', () => {
  assert.deepEqual(Refs.cssRefs('/* url(a.png) */ x { background: url( "b c.png" ), url(d.png) } y::after { content: "/* not a comment */" } @import url(e.css);').map(r => r.ref), ['e.css', 'b c.png', 'd.png']);
  assert.deepEqual(Refs.cssRules('a, b { color: red !important } @media (max-width: 600px) { c { width: 100% } }'),
    [{ media: '', selector: 'a, b', decls: [['color', 'red', true]] }, { media: '(max-width: 600px)', selector: 'c', decls: [['width', '100%', false]] }]);
  assert.deepEqual(Refs.declarations('background: url(data:image/png;base64,AA==); color: #fff').map(d => d[0]), ['background', 'color']);
});
test('what only Outlook reads', () => {
  assert.equal(Refs.outlookCode('[if !mso]><!'), '');
  const code = Refs.outlookCode('[if gte mso 9]><v:roundrect href="https://example.com/?a=1&amp;b=2" fillcolor="#c00"><center>Shop <b>now</b></center></v:roundrect><![endif]');
  assert.deepEqual(Refs.outlookRefs(code).links, [{ href: 'https://example.com/?a=1&b=2', text: 'Shop now', tag: 'v:roundrect' }]);
});

console.log('\nComparing two versions');
const C = require('../js/compare.js');
const text = (...lines) => lines.map(t => (Array.isArray(t) ? { words: C.wordsIn(t[0]), hidden: t[1] } : { words: C.wordsIn(t), hidden: '' }));
const side = (blocks, more) => Object.assign({ sent: false, zip: false, subject: '', from: '', blocks, links: [], pictures: [], elements: [], rules: [], outlook: '', checks: [], code: '', plain: null, files: [] }, more);
// The differences as the lines of the summary, without its first line.
const said = (a, b) => C.summary(C.diff(a, b), 'R1', 'R2').split('\n').slice(2).map(l => l.replace(/^- /, ''));
const edits = (a, b) => said(side(text(...a)), side(text(...b))).slice(1);

test('changed words, with a few words around them', () => {
  assert.deepEqual(edits(['Save 20% on your first bag until Friday.'], ['Save 25% on your first bag until Friday.']), ['Save [20% → 25%] on your first bag until Friday.']);
  assert.deepEqual(edits(['Offer ends Friday . Hurry'], ['Offer ends Friday. Hurry']), ['Offer ends [Friday . → Friday.] Hurry']);
  assert.deepEqual(said(side(text('Call today')), side(text('Call today'))), ['No differences.']);
});
test('words are matched inside their own paragraph', () => {
  // The full stops used to be paired across paragraphs, so "everyone." showed up as changed.
  assert.deepEqual(edits(['Come to the market.', 'This paragraph is only in round one.', 'It ends Friday at noon for everyone.'],
    ['Come to the market.', 'It ends Sunday at noon for everyone.', 'Here is a brand new closing paragraph.']),
  ['Removed: This paragraph is only in round one.', 'It ends [Friday → Sunday] at noon for everyone.', 'Added: Here is a brand new closing paragraph.']);
});
test('added, removed, moved and rewritten paragraphs', () => {
  const a = ['Spring sale starts Monday', 'Bring your own mug and save', 'Closing time is six o’clock sharp'];
  assert.deepEqual(edits(a, [a[0], 'A new line about parking', a[1], a[2]]), ['Added: A new line about parking']);
  assert.deepEqual(edits(a, [a[0], a[2]]), ['Removed: Bring your own mug and save']);
  assert.deepEqual(edits(a, [a[1], a[0], a[2]]).length, 1);
  assert.match(edits(a, [a[1], a[0], a[2]])[0], /^Moved: /);
  assert.deepEqual(edits(a, [a[0], 'Dogs are welcome', a[2]]), ['[Bring your own mug and save → Dogs are welcome]']);
});
test('a paragraph put between the halves of one that was split', () => {
  const got = edits(['The market opens at nine on Saturday. Parking is free all day behind the hall.'],
    ['The market opens at nine on Saturday.', 'Bring cash for the food stalls', 'Parking is free all day behind the hall.']);
  assert.ok(got.includes('Added: Bring cash for the food stalls'), got.join('\n'));
});
test('hidden text at the top is the inbox preview, and is listed once', () => {
  const got = said(side(text(['20% off this week', 'hidden'], 'Autumn blends')), side(text(['25% off this week', 'hidden'], 'Autumn blends')));
  assert.deepEqual(got, ['Inbox preview', 'Preview text: [20% → 25%] off this week']);
});
test('text that’s now hidden, or shown again', () => {
  assert.deepEqual(said(side(text('Hello there', 'Free delivery today')), side(text('Hello there', ['Free delivery today', 'hidden']))), ['Text', 'Now hidden: Free delivery today']);
  assert.deepEqual(said(side(text('Hello there', ['Tap to call', 'some'])), side(text('Hello there', 'Tap to call'))), ['Text', 'Now visible on all screens: Tap to call']);
});
test('bold, headings and lists: the same change in several places is one card', () => {
  const set = (t, looks) => text(t).map(b => ({ hidden: '', words: b.words.map(w => Object.assign({}, w, { look: looks[w.s] || '' })) }));
  assert.deepEqual(said(side(set('Use code AUTUMN20 before Friday', { AUTUMN20: 'bold' })), side(set('Use code AUTUMN20 before Friday', { Friday: 'bold' }))),
    ['Formatting', '“AUTUMN20”: no longer bold', '“Friday”: now bold']);
  assert.deepEqual(said(side(set('One and two', {})), side(set('One and two', { One: 'italic', two: 'italic' }))), ['Formatting', '“One”, “two”: now italic']);
  // The new word took over the old one's bold, so only the word changed.
  assert.deepEqual(said(side(set('Save 20% today', { '20%': 'bold' })), side(set('Save 25% today', { '25%': 'bold' }))), ['Text', 'Save [20% → 25%] today']);
});
test('repeated buttons: the picture next to each says which one is gone', () => {
  const near = names => names.map(n => (n ? [n] : []));
  const d = C.diffText(text('Shop now', 'Shop now', 'Shop now'), text('Shop now', 'Shop now'), near(['a.png', 'b.png', 'c.png', '']), near(['b.png', 'c.png', '']));
  assert.deepEqual(d.pairs, [[1, 0], [2, 1]]);
  assert.deepEqual(d.cards.map(c => [c.type, c.before]), [['removed', [[0, 0], [0, 1]]]]);
});
test('5,000 random edits: every word that isn’t marked is the same in both, in the same order', () => {
  let x = 11;
  const rnd = n => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return (x >>> 8) % n; };
  const V = 'the a to and save offer ends Friday Sunday now more order coffee roast free store late garden . , ! 20% $5 {{first_name}}'.split(' ');
  const line = () => Array.from({ length: 1 + rnd(12) }, () => V[rnd(V.length)]).join(' ').replace(/ ([.,!])/g, '$1');
  const seq = (blocks, marked) => blocks.flatMap((b, i) => b.words.filter((w, k) => !marked.has(i + ':' + k)).map((w, k) => (w.gap || !k ? ' ' : '') + w.s)).join('').replace(/ /g, '');
  for (let run = 0; run < 5000; run++) {
    const a = Array.from({ length: 1 + rnd(6) }, line), b = a.slice();
    for (let e = rnd(4); e >= 0; e--) {
      const k = rnd(b.length || 1), how = rnd(5), w = (b[k] || 'x').split(' ');
      if (how === 0) b.splice(k, 0, line());
      else if (how === 1 && b.length > 1) b.splice(k, 1);
      else if (how === 2 && b.length > 1) b.splice(rnd(b.length), 0, b.splice(k, 1)[0]);
      else if (how === 3 && w.length > 2) b.splice(k, 1, w.slice(0, 1 + rnd(w.length - 1)).join(' '), w.slice(-1)[0]);
      else { w[rnd(w.length)] = V[rnd(V.length)]; b[k] = w.join(' '); }
    }
    const A = text(...a), B = text(...b), d = C.diffText(A, B);
    const marks = s => { const all = d.cards.flatMap(c => c[s]).map(p => p.join(':')); assert.equal(new Set(all).size, all.length, 'marked twice'); return new Set(all); };
    assert.equal(seq(A, marks('before')), seq(B, marks('after')), JSON.stringify([a, b]));
  }
});
test('links: address, page and campaign codes, grouped when they changed the same way', () => {
  const link = (label, href, more) => Object.assign({ ref: '', label, href }, more);
  const links = (a, b) => said(side([], { links: a }), side([], { links: b })).slice(1);
  assert.deepEqual(links([link('Shop', 'https://a.example/shop?utm_campaign=r1&x=1'), link('Help', 'https://a.example/help?utm_campaign=r1')],
    [link('Shop', 'https://a.example/shop?utm_campaign=r2&x=1'), link('Help', 'https://a.example/help?utm_campaign=r2')]), ['“Shop”, “Help”: utm_campaign: r1 → r2']);
  assert.deepEqual(links([link('Map', 'http://a.example/map')], [link('Map', 'https://a.example/map')]), ['“Map”: http://a.example → https://a.example']);
  assert.deepEqual(links([], [link('New', 'https://a.example/new')]), ['Added: “New”, https://a.example/new']);
  assert.deepEqual(links([link('Shop', 'https://a.example/', { outlook: true })], [link('Shop', 'https://a.example/x', { outlook: true })]), ['“Shop” (Outlook copy): / → /x']);
  const tracked = ['shop', 'help', 'map'].map((p, i) => [link(p, 'https://a.example/' + p), link(p, 'https://click.example/q' + i)]);
  assert.deepEqual(links(tracked.map(p => p[0]), tracked.map(p => p[1])), ['3 links moved: https://a.example → https://click.example']);
});
test('a link that moved to other words', () => {
  const blocks = () => text('Read the terms or call us'), at = (label, from, to) => ({ ref: '', label, href: 'https://a.example/', from, to });
  assert.deepEqual(said(side(blocks(), { links: [at('terms', 2, 3)] }), side(blocks(), { links: [at('call us', 4, 6)] })), ['Links', '“call us”: link text: terms → call us']);
});
const pic = more => Object.assign({ ref: '', kind: 'image', src: 'https://a.example/i.png', name: 'i.png', alt: 'x', size: '100 × 50', hash: '', pixel: false, remote: true, scheme: 'https', file: -1, hidden: '', el: -1 }, more);
const pics = (a, b) => said(side([], { pictures: a }), side([], { pictures: b })).slice(1);
test('images: file, alt text, size, address, and an image turned into a background', () => {
  const local = more => pic(Object.assign({ src: 'img/i.png', remote: false, scheme: 'relative' }, more));
  assert.deepEqual(pics([local({ hash: '1' })], [local({ hash: '2' })]), ['i.png: different file']);
  assert.deepEqual(pics([local({ hash: '1' })], [local({ hash: '1', src: 'img/j.png', name: 'j.png' })]), ['j.png: file renamed from i.png']);
  assert.deepEqual(pics([local({ hash: '1' })], [local({ hash: '' })]), ['i.png: the file is missing now']);
  assert.deepEqual(pics([local({ hash: '1' })], [pic()]), ['i.png: now hosted on the web']);
  assert.deepEqual(pics([pic({ alt: null })], [pic({ alt: 'Beans', size: '120 × 60' })]), ['i.png: alt text (none) → “Beans”; size 100 × 50 → 120 × 60']);
  assert.deepEqual(pics([pic()], [pic({ hidden: 'hidden' })]), ['i.png: now hidden']);
  assert.deepEqual(pics([pic()], [pic({ kind: 'background' })]), ['i.png: now a background, was an image']);
  assert.deepEqual(pics([pic({ pixel: true })], []), []);
});
test('images that traded places or moved past some text', () => {
  const [a, b] = ['a.png', 'b.png'].map(name => pic({ src: 'https://a.example/' + name, name, at: 0 }));
  assert.deepEqual(pics([a, b], [b, a]), ['Moved: a.png']);
  const blocks = () => text('Two words'), at = n => ({ pictures: [Object.assign({}, a, { at: n })] });
  assert.deepEqual(said(side(blocks(), at(0)), side(blocks(), at(2))), ['Images', 'Moved: a.png']);
});
test('styles: around the same words, in the stylesheet, and written another way', () => {
  const doc = (props, more) => {
    const blocks = text('Hello there');
    blocks[0].words.forEach(w => { w.el = 1; });
    return side(blocks, Object.assign({ elements: [{ ref: '', tag: 'body', props: {}, parent: -1, from: 0, to: 2, label: '', prev: '', bare: '' }, { ref: 'any:0', tag: 'p', props, parent: 0, from: 0, to: 2, label: 'Hello there', prev: '', bare: '' }] }, more));
  };
  assert.deepEqual(said(doc({ color: '#111', padding: '0' }), doc({ color: '#C00', padding: '0px' })), ['Layout and style', '“Hello there”: color: #111 → #C00']);
  assert.deepEqual(said(doc({ color: '#FFF' }), doc({ color: 'white' })), ['No differences.']);
  const rules = size => ({ rules: [{ media: '(max-width:600px)', selector: '.copy', props: { 'font-size': size } }] });
  assert.deepEqual(said(doc({}, rules('16px')), doc({}, rules('18px'))), ['Layout and style', '.copy ((max-width:600px)): font-size: 16px → 18px']);
  // A class nothing in the stylesheet mentions makes no difference.
  assert.deepEqual(said(doc({ class: 'a' }), doc({ class: 'b' })), ['No differences.']);
});
test('attachments, a forgotten plain-text version, and checks', () => {
  const mail = (t, more) => side(text(t), Object.assign({ sent: true, plain: text('Save 20%') }, more));
  const got = said(mail('Save 20%', { files: [{ name: 'a.pdf', hash: '1' }], checks: [{ id: 'x', level: 'error', title: 'Broken link' }] }), mail('Save 25%', { files: [{ name: 'a.pdf', hash: '2' }] }));
  assert.deepEqual(got.filter(Boolean), ['Text', 'Save [20% → 25%]', 'Attachments', 'New version: a.pdf', 'Plain-text version', 'Not updated: it still has the old wording.', 'Checks', 'Fixed: Broken link']);
  // A zip's fonts aren't attachments of the email that was sent.
  assert.deepEqual(said(side([], { zip: true, files: [{ name: 'a.woff2', hash: '1' }] }), side([], { sent: true })), ['No differences.']);
});
test('replaced pictures: identical, saved again, one part changed, or different', () => {
  const W = 200, H = 100;
  const draw = f => { const px = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < W * H; i++) px.set(f(i % W, Math.floor(i / W), i).concat(255), i * 4); return px; };
  const photo = (x, y) => [x, y * 2, (x + y) % 256], noise = i => (Math.imul(i, 2654435761) >>> 29) - 3;
  const base = draw(photo);
  assert.equal(C.pixelDiff(base, draw(photo), W, H).look, 'identical');
  assert.equal(C.pixelDiff(base, draw((x, y, i) => photo(x, y).map(v => v + noise(i))), W, H).look, 'close');
  const part = C.pixelDiff(base, draw((x, y) => (x >= 40 && x < 80 && y >= 20 && y < 40 ? [255, 0, 0] : photo(x, y))), W, H);
  assert.deepEqual([part.look, part.box], ['part', [0.2, 0.2, 0.4, 0.4]]);
  assert.equal(C.pixelDiff(base, draw((x, y) => [255 - x, 40, 90]), W, H).look, 'different');
});
test('rounds in file names and subjects', () => {
  assert.deepEqual(C.versionOf('Autumn_R2_handoff (1).zip'), { key: 'autumn handoff', round: 2 });
  assert.deepEqual(C.versionOf('Promo email v03 FINAL.html'), { key: 'promo email', round: 3 });
  assert.deepEqual(C.versionOf('Email2_2026-03-14.html'), { key: 'email2', round: null });
  assert.equal(C.subjectKey('[TEST] FW: R3 - Spring sale'), C.subjectKey('Spring sale'));
});
test('which emails are versions of each other', () => {
  // One campaign: the same title and pages of the same small print, so by text alone they're all alike.
  const small = Array.from({ length: 400 }, (_, i) => 'term' + i).join(' ');
  const rec = (name, body) => ({ id: name, name, added: 0, parsed: { subject: 'Brand update', kind: 'html' }, meta: { print: C.fingerprint(body + ' ' + small) } });
  const all = [rec('Brand_Email1_R1.zip', 'Ask about dosing'), rec('Brand_Email1_R2.zip', 'Ask about the new dosing'), rec('Brand_Email2_R1.zip', 'See the study results'), rec('Brand_Email2_R2.zip', 'See all the study results')];
  const partner = i => (C.partner(all[i], all) || {}).name;
  assert.deepEqual([0, 1, 2, 3].map(partner), ['Brand_Email1_R2.zip', 'Brand_Email1_R1.zip', 'Brand_Email2_R2.zip', 'Brand_Email2_R1.zip']);
  // Pasted code has no name to go by, so the text decides.
  const long = 'Three new roasts for colder mornings arrive this week. Come by the shop to taste them all, or order online and get them by Friday.';
  const pasted = (id, body) => ({ id, name: 'Pasted HTML.html', added: 0, parsed: { subject: '', kind: 'html' }, meta: { print: C.fingerprint(body) } });
  assert.equal(C.kinship(pasted('a', long), pasted('b', long.replace('Friday', 'Monday'))), 1);
  assert.equal(C.kinship(pasted('a', long), pasted('b', 'Minutes of the meeting held on Tuesday in the main hall with all members present.')), 0);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
