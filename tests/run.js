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
    tables: { total: 0, layout: 0, presentation: 0 }, dark: { styles: true, meta: '' }, hasPlainText: false,
    images: [img(0, 'assets/img/logo.png'), img(1, 'assets/img/footer-mark.png')] };
  const rt = { ready: true, imagesOn: true, images: [{ broken: false }, { broken: true }] };
  const checks = Inspect.buildChecks(a, m, Inspect.headerInfo([]), rt);
  const by = t => checks.find(c => c.title.startsWith(t));
  assert.equal(by('1 file is missing from the zip').level, 'error');
  assert.deepEqual(by('1 file is missing from the zip').refs, { type: 'image', idx: [1] });
  assert.equal(by('File names differ').level, 'warn');
  assert.equal(by('2 images use relative paths').level, 'info');
  assert.equal(by('1 file in the zip isn’t used').level, 'info');
  assert.ok(!checks.some(c => /didn’t load/.test(c.title)), 'the missing image is not reported twice');
  // The same HTML opened on its own: relative paths are a warning.
  const alone = Inspect.buildChecks(a, Mime.parseHtml(enc.encode(m.html), 'index.html'), Inspect.headerInfo([]), rt);
  assert.equal(alone.find(c => /relative paths/.test(c.title)).level, 'warn');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
