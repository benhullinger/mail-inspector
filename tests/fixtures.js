'use strict';
/*
 * Synthetic test messages. Each builder returns bytes (Uint8Array).
 * `node tests/make-fixtures.js` also writes them to tests/fixtures/ so they
 * can be dropped into the app by hand.
 */
const zlib = require('zlib');
const { buildMsg, compressRtf, latin1 } = require('./lib/msg-builder.js');

const enc = new TextEncoder();
const b64 = u8 => Buffer.from(u8).toString('base64').replace(/.{76}/g, '$&\r\n');

/* A small PNG (coral bars) built with zlib so no binary files are needed. */
function png(w = 120, h = 36, a = [0xdd, 0x61, 0x4c], b = [0x11, 0x18, 0x27], barW = 12) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const p = y * (w * 3 + 1) + 1 + x * 3;
      const c = Math.floor(x / barW) % 2 === 0 ? a : b;
      raw[p] = c[0]; raw[p + 1] = c[1]; raw[p + 2] = c[2];
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

/* ── EML: UTF-8 everywhere, split encoded-words, related images, RFC 2231 ── */
function newsletterEml() {
  const subjB = Buffer.from('Menu de noël 🎄').toString('base64');
  const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Winter menu</title></head>' +
    '<body><div style="display:none;max-height:0;overflow:hidden">Crème brûlée is back for winter.&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;</div>' +
    '<p>Crème brûlée — “quoted” ✓</p><img src="cid:logo@example.org" alt="Café Olé logo" width="120">' +
    '<a href="https://example.org/menu?utm_source=email&amp;utm_campaign=winter">See the menu</a></body></html>';
  const eml = [
    'Return-Path: <bounce@news.example.org>',
    'Received: from out.example.org (out.example.org [198.51.100.7])',
    '\tby mx.example.net with ESMTPS id abc; Tue, 10 Nov 2026 08:00:05 -0600',
    'Received: from app.example.org by out.example.org with ESMTP id def; Tue, 10 Nov 2026 08:00:01 -0600',
    'Authentication-Results: mx.example.net; spf=pass smtp.mailfrom=news.example.org;',
    ' dkim=pass header.d=example.org; dmarc=fail header.from=example.org',
    'From: =?UTF-8?Q?Caf=C3=A9_Ol=C3=A9?= <news@example.org>',
    'To: "Doe, Jane" <jane@example.net>, bob@example.net',
    `Subject: =?UTF-8?B?${subjB}?=`,
    ' =?UTF-8?Q?_=E2=80=94_r=C3?= =?UTF-8?Q?=A9servez?=',
    'Date: Tue, 10 Nov 2026 08:00:00 -0600',
    'Message-ID: <x1@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="==MIX=="',
    '',
    'This is a multi-part message in MIME format.',
    '',
    '--==MIX==',
    'Content-Type: multipart/alternative; boundary="==ALT=="',
    '',
    '--==ALT==',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'Caf=C3=A9 Ol=C3=A9 =E2=80=94 the winter menu is here.=20',
    'Soft=',
    ' break joined.',
    '',
    '--==ALT==',
    'Content-Type: multipart/related; boundary="==REL=="; type="text/html"',
    '',
    '--==REL==',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    html,
    '--==REL==',
    'Content-Type: image/png',
    'Content-Transfer-Encoding: base64',
    'Content-ID: <logo@example.org>',
    'Content-Disposition: inline',
    '',
    b64(png()),
    '--==REL==--',
    '',
    '--==ALT==--',
    '',
    '--==MIX==',
    'Content-Type: application/pdf; name="menu.pdf"',
    "Content-Disposition: attachment; filename*=UTF-8''men%C3%BA%20d%C3%A9cembre.pdf",
    'Content-Transfer-Encoding: base64',
    '',
    'JVBERi0xLjQKJcOkw7zDtsOfCg==',
    '--==MIX==',
    'Content-Type: message/rfc822',
    'Content-Disposition: attachment',
    '',
    'From: someone@example.com',
    'Subject: Fwd: Original note',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Forwarded body.',
    '--==MIX==--',
    '',
  ].join('\r\n');
  return enc.encode(eml);
}

/* ── MSG with PR_HTML in windows-1252, recipients, inline image, embedded message ── */
const TRANSPORT = [
  'Received: from mail.contoso.example (mail.contoso.example [203.0.113.9]) by mx.fabrikam.example with ESMTPS; Mon, 16 Nov 2026 14:02:11 +0000',
  'Authentication-Results: mx.fabrikam.example; spf=pass smtp.mailfrom=contoso.example; dkim=pass header.d=contoso.example; dmarc=pass header.from=contoso.example',
  'From: Dana Whitfield <dana@contoso.example>',
  'To: Sam Lee <sam@fabrikam.example>, Priya Patel <priya@fabrikam.example>',
  'Subject: Q4 budget review',
  'Date: Mon, 16 Nov 2026 14:02:00 +0000',
  'Message-ID: <q4-review@contoso.example>',
  'MIME-Version: 1.0',
  '',
].join('\r\n');

function outlookHtmlMsg() {
  const html = '<html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1252"></head>' +
    '<body lang="EN-US"><p>Hi all — the café budget is attached.</p>' +
    '<p><img width="120" height="36" src="cid:image001.png@01DB3A2C.5F0E1D40" alt="Contoso"></p></body></html>';
  const cp1252 = new TextDecoder('windows-1252');
  // Encode to windows-1252 bytes by reverse lookup.
  const table = new Map();
  for (let b = 0; b < 256; b++) table.set(cp1252.decode(Uint8Array.of(b)), b);
  const htmlBytes = Uint8Array.from(html, ch => table.get(ch) ?? 0x3f);
  return buildMsg({
    str: {
      0x001a: 'IPM.Note',
      0x0037: 'Q4 budget review — final',
      0x0c1a: 'Dana Whitfield',
      0x0c1e: 'SMTP',
      0x0c1f: 'dana@contoso.example',
      0x5d01: 'dana@contoso.example',
      0x0e04: 'Sam Lee; Priya Patel',
      0x0e03: 'Ops Team',
      0x1000: 'Hi all — the café budget is attached.',
      0x007d: TRANSPORT,
      0x1035: '<q4-review@contoso.example>',
    },
    long: { 0x3fde: 1252, 0x3ffd: 1252 },
    time: { 0x0039: new Date('2026-11-16T14:02:00Z') },
    bin: { 0x1013: htmlBytes },
    recipients: [
      { str: { 0x3001: 'Sam Lee', 0x3002: 'SMTP', 0x3003: 'sam@fabrikam.example', 0x39fe: 'sam@fabrikam.example' }, long: { 0x0c15: 1 } },
      { str: { 0x3001: 'Priya Patel', 0x3002: 'SMTP', 0x3003: 'priya@fabrikam.example', 0x39fe: 'priya@fabrikam.example' }, long: { 0x0c15: 1 } },
      { str: { 0x3001: 'Ops Team', 0x3002: 'EX', 0x3003: '/o=Contoso/ou=Exchange/cn=Recipients/cn=ops', 0x39fe: 'ops@contoso.example' }, long: { 0x0c15: 2 } },
    ],
    attachments: [
      {
        str: { 0x3001: 'image001.png', 0x3704: 'image001.png', 0x3707: 'image001.png', 0x370e: 'image/png', 0x3712: 'image001.png@01DB3A2C.5F0E1D40' },
        long: { 0x3705: 1 }, bool: { 0x7ffe: true }, bin: { 0x3701: png() },
      },
      {
        str: { 0x3001: 'Budget FY27.xlsx', 0x3707: 'Budget FY27.xlsx', 0x370e: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        long: { 0x3705: 1 }, bin: { 0x3701: enc.encode('PK\u0003\u0004 not really a spreadsheet') },
      },
      {
        str: { 0x3001: 'Re: travel policy' },
        long: { 0x3705: 5 },
        embedded: {
          str: { 0x001a: 'IPM.Note', 0x0037: 'Re: travel policy', 0x0c1a: 'Lee Ortiz', 0x5d01: 'lee@contoso.example', 0x1000: 'Approved — thanks.' },
          time: { 0x0039: new Date('2026-11-12T09:15:00Z') },
          recipients: [{ str: { 0x3001: 'Dana Whitfield', 0x39fe: 'dana@contoso.example' }, long: { 0x0c15: 1 } }],
        },
      },
    ],
  });
}

/* ── MSG whose HTML exists only inside compressed RTF ── */
const ENCAPSULATED_RTF = [
  '{\\rtf1\\ansi\\ansicpg1252\\fromhtml1 \\fbidis \\deff0{\\fonttbl',
  '{\\f0\\fswiss\\fcharset0 Arial;}',
  '{\\f1\\fmodern Courier New;}',
  '{\\f2\\fnil\\fcharset2 Symbol;}}',
  '{\\colortbl\\red0\\green0\\blue0;\\red5\\green99\\blue193;}',
  '\\uc1\\pard\\plain\\deftab360 \\f0\\fs24 ',
  '{\\*\\htmltag19 <html>}',
  '{\\*\\htmltag34 <head>}',
  '{\\*\\htmltag1 \\par }',
  '{\\*\\htmltag241 <style>}',
  '{\\*\\htmltag241 p \\{ color: #333; \\}}',
  '{\\*\\htmltag249 </style>}',
  '{\\*\\htmltag41 </head>}',
  '{\\*\\htmltag50 <body lang="EN-US">}\\htmlrtf \\lang1033 \\htmlrtf0 ',
  '{\\*\\htmltag96 <div>}\\htmlrtf {\\htmlrtf0 ',
  "{\\*\\htmltag64 <p>}\\htmlrtf {\\htmlrtf0 Caf\\'e9 lunch \\u8212\\'97 Friday{\\*\\htmltag84 &nbsp;}\\htmlrtf \\'a0\\htmlrtf0 at noon\\htmlrtf\\par }\\htmlrtf0",
  '{\\*\\htmltag72 </p>}',
  '{\\*\\htmltag84 <a href="https://example.com/order">}\\htmlrtf {\\field{\\*\\fldinst{HYPERLINK "https://example.com/order"}}{\\fldrslt\\cf1\\ul \\htmlrtf0 Order here\\htmlrtf }}\\htmlrtf0 {\\*\\htmltag92 </a>}',
  '{\\*\\htmltag104 </div>}\\htmlrtf }\\htmlrtf0 ',
  '{\\*\\htmltag58 </body>}',
  '{\\*\\htmltag27 </html>}}',
].join('\r\n');

function outlookRtfMsg() {
  return buildMsg({
    str: {
      0x001a: 'IPM.Note',
      0x0037: 'Lunch order for Friday',
      0x0c1a: 'Morgan Diaz',
      0x0c1e: 'SMTP',
      0x0c1f: 'morgan@example.com',
      0x1000: 'Café lunch — Friday at noon\r\nOrder here <https://example.com/order>',
    },
    time: { 0x0039: new Date('2026-11-20T17:30:00Z') },
    bin: { 0x1009: compressRtf(latin1(ENCAPSULATED_RTF)) },
    recipients: [{ str: { 0x3001: 'Kitchen', 0x39fe: 'kitchen@example.com' }, long: { 0x0c15: 1 } }],
  });
}

/* ── Zip: index.html + assets folder, the way design handoffs arrive ──────
 * Inside a top-level folder, with a linked stylesheet whose url() paths are
 * relative to the stylesheet, a web font, a background, VML for Outlook, one
 * name in the wrong case, one missing file, one unused file and Mac junk. */
function bundleFiles() {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lumen Coffee — autumn blends</title>
<link rel="stylesheet" href="assets/css/styles.css">
</head>
<body style="margin:0;background:#F4EFE8">
<div style="display:none;max-height:0;overflow:hidden">Three new roasts, and 20% off your first bag this week.&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" class="card" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px;background:#FFFFFF">
    <tr><td style="padding:24px 32px"><img src="assets/img/logo.png" width="160" height="40" alt="Lumen Coffee" style="display:block"></td></tr>
    <tr><td class="hero" background="assets/img/bg.png" style="padding:0">
      <!--[if gte mso 9]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:600px;height:240px"><v:fill type="frame" src="assets/img/bg.png" /><v:textbox inset="0,0,0,0"><![endif]-->
      <img src="assets/img/Hero.PNG" width="600" alt="Three bags of coffee on a wooden table" style="display:block;width:100%;height:auto">
      <!--[if gte mso 9]></v:textbox></v:rect><![endif]-->
    </td></tr>
    <tr><td class="copy" style="padding:28px 32px;font:16px/1.6 Georgia,serif;color:#2B211B">
      <h1 style="margin:0 0 12px;font-size:30px;line-height:36px">Autumn blends are here</h1>
      <p style="margin:0 0 20px">Three new roasts for colder mornings. Use code <b>AUTUMN20</b> for 20% off your first bag.</p>
      <a href="https://lumen-coffee.example/shop?utm_source=email&amp;utm_campaign=autumn" class="btn" style="display:inline-block;padding:12px 22px;background:#7A4B2A;color:#FFFFFF;text-decoration:none">Shop the blends</a>
    </td></tr>
    <tr><td style="padding:0 32px 28px"><img srcset="assets/img/badge.png 1x, assets/img/badge@2x.png 2x" src="assets/img/badge.png" width="96" alt="Fair trade certified"></td></tr>
    <tr><td style="padding:18px 32px;font:12px/1.5 Arial,sans-serif;color:#6B5E55;border-top:1px solid #EEE6DC">
      <img src="assets/img/footer-mark.png" width="24" height="24" alt=""> Lumen Coffee · 12 Roastery Lane<br>
      <a href="https://lumen-coffee.example/unsubscribe" style="color:#6B5E55">Unsubscribe</a>
      <img src="{{open_pixel_url}}" width="1" height="1" alt="">
    </td></tr>
  </table>
</td></tr></table>
</body>
</html>
`;
  const css = `@font-face { font-family: "Lumen Display"; src: url("../fonts/lumen-display.woff2") format("woff2"); }
h1 { font-family: "Lumen Display", Georgia, serif; }
.hero { background-image: url(../img/bg.png); background-size: cover; }
@media (prefers-color-scheme: dark) {
  body, .card { background: #1E1914 !important; }
  .copy { color: #EFE6DB !important; }
}
@media (max-width: 620px) {
  .card { width: 100% !important; }
}
`;
  return [
    { name: 'autumn-blends/index.html', data: enc.encode(html) },
    { name: 'autumn-blends/assets/css/styles.css', data: enc.encode(css) },
    { name: 'autumn-blends/assets/img/logo.png', data: png(160, 40, [0x7a, 0x4b, 0x2a], [0xf4, 0xef, 0xe8], 40) },
    { name: 'autumn-blends/assets/img/hero.png', data: png(600, 240, [0x7a, 0x4b, 0x2a], [0xc9, 0x9a, 0x6b], 60) },
    { name: 'autumn-blends/assets/img/bg.png', data: png(60, 24, [0xee, 0xe6, 0xdc], [0xe2, 0xd6, 0xc8], 6), method: 0 },
    { name: 'autumn-blends/assets/img/badge.png', data: png(96, 32, [0x2f, 0x6b, 0x3b], [0xff, 0xff, 0xff], 16), descriptor: true },
    { name: 'autumn-blends/assets/img/badge@2x.png', data: png(192, 64, [0x2f, 0x6b, 0x3b], [0xff, 0xff, 0xff], 32) },
    { name: 'autumn-blends/assets/img/hero-old.png', data: png(60, 24) },
    { name: 'autumn-blends/assets/fonts/lumen-display.woff2', data: enc.encode('wOF2 placeholder') },
    { name: '__MACOSX/autumn-blends/._index.html', data: enc.encode('mac resource fork') },
    { name: 'autumn-blends/.DS_Store', data: enc.encode('junk') },
  ];
}
function emailBundleZip() {
  return require('./lib/zip-writer.js').zip(bundleFiles());
}

module.exports = { newsletterEml, outlookHtmlMsg, outlookRtfMsg, ENCAPSULATED_RTF, png, bundleFiles, emailBundleZip };
