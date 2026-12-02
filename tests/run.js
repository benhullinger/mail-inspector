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

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
