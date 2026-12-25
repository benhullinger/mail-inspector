/*
 * Mail Inspector — built-in sample email.
 * A fictional community-garden newsletter on reserved example domains. It has a
 * few deliberate problems (an unfilled merge tag, an image without alt text,
 * "click here", an http:// link and an image URL that can't load) so every
 * kind of check has something to show. Round 2 fixes most of them, for trying
 * the comparison.
 */
(function (root) {
  'use strict';

  const logoSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="440" height="88" viewBox="0 0 220 44">' +
    '<rect width="44" height="44" rx="10" fill="#2F6B3B"/>' +
    '<path d="M21 36c-1-11 4-19 14-24-11 0-18 6-18 15-2-4-6-6-10-6 1 8 6 13 14 15z" fill="#CFE8B9"/>' +
    '<text x="56" y="21" font-family="Georgia,serif" font-size="18" font-weight="700" fill="#3F7F3A">Fernwood</text>' +
    '<text x="56" y="37" font-family="Arial,sans-serif" font-size="10" letter-spacing="1.8" fill="#6E8F74">COMMUNITY GARDEN</text></svg>';

  let sprouts = '';
  for (let x = 30; x < 600; x += 45) {
    const y = 196 + (x % 2) * 2;
    sprouts += `<path d="M${x} ${y}v-18" stroke="#3E7A3A" stroke-width="3" stroke-linecap="round"/>` +
      `<path d="M${x} ${y - 14}c-10-2-14-9-14-14 8 0 13 5 14 14z" fill="#5FA052"/>` +
      `<path d="M${x} ${y - 10}c9-3 14-9 13-15-8 1-13 7-13 15z" fill="#78B867"/>`;
  }
  const heroSvg = round => '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="520" viewBox="0 0 600 260">' +
    '<rect width="600" height="260" fill="#E6F0DA"/>' +
    (round === 2 ? '<circle cx="470" cy="84" r="54" fill="#EF8E3C"/>' : '<circle cx="488" cy="72" r="40" fill="#F2C14E"/>') +
    '<path d="M0 150Q150 112 300 140T600 128V260H0Z" fill="#B7D49C"/>' +
    '<rect y="186" width="600" height="74" fill="#7A5236"/>' +
    '<path d="M0 214H600M0 238H600" stroke="#5E3E28" stroke-width="4"/>' + sprouts + '</svg>';
  const heroUri = round => 'data:image/svg+xml,' + encodeURIComponent(heroSvg(round));

  const html = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>Spring Planting Day</title>
<style>
  body { margin: 0; padding: 0; background: #F1F4EC; }
  a { color: #2F6B3B; }
  .btn a { color: #ffffff !important; text-decoration: none; }
  @media (max-width: 620px) {
    .container { width: 100% !important; }
    .px { padding-left: 22px !important; padding-right: 22px !important; }
    .stack { display: block !important; width: 100% !important; padding: 0 !important; box-sizing: border-box; }
    .stack + .stack { padding-top: 14px !important; }
    .h1 { font-size: 30px !important; line-height: 34px !important; }
  }
  @media (prefers-color-scheme: dark) {
    body, .bg { background: #141813 !important; }
    .card { background: #1E241C !important; }
    .ink { color: #E7EEE1 !important; }
    .soft { color: #AFC0A9 !important; }
    .tile { background: #263024 !important; }
    a { color: #9FD68E !important; }
    .btn { background: #4E9B45 !important; }
  }
</style>
</head>
<body class="bg" style="margin:0;padding:0;background:#F1F4EC;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#F1F4EC;">Plots, seedlings and coffee on Saturday, April 11. Bring gloves &mdash; we&rsquo;ll bring the rest.&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" style="background:#F1F4EC;">
<tr><td align="center" style="padding:28px 12px;">
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="container card" style="width:600px;max-width:600px;background:#FFFFFF;border-radius:10px;overflow:hidden;">
    <tr><td class="px" style="padding:26px 40px 18px;">
      <a href="https://fernwood-garden.example/?utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=spring-2026"><img src="cid:logo.fernwood@example" width="220" height="44" alt="Fernwood Community Garden" style="display:block;border:0;"></a>
    </td></tr>
    <tr><td><img src="${heroUri(1)}" width="600" style="display:block;width:100%;height:auto;border:0;"></td></tr>
    <tr><td class="px" style="padding:30px 40px 6px;font-family:Georgia,'Times New Roman',serif;">
      <p class="soft" style="margin:0 0 10px;font-family:Arial,Helvetica,sans-serif;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#5B7A62;">Saturday, April 11 &middot; 9 am&ndash;1 pm</p>
      <h1 class="h1 ink" style="margin:0 0 16px;font-size:36px;line-height:40px;color:#1E3524;font-weight:700;">Spring Planting Day is almost here</h1>
      <p class="ink" style="margin:0 0 14px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:25px;color:#2A3B2E;">Hi {{first_name}},</p>
      <p class="ink" style="margin:0 0 22px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:25px;color:#2A3B2E;">The beds are turned and the compost is ready. Come help us put in this year&rsquo;s tomatoes, beans and pollinator flowers. New gardeners are welcome; we&rsquo;ll pair you with someone who has done this before.</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td class="btn" style="background:#2F6B3B;border-radius:6px;">
          <a href="https://fernwood-garden.example/plots?utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=spring-2026&amp;utm_content=button" style="display:inline-block;padding:13px 24px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:bold;color:#FFFFFF;text-decoration:none;">Reserve a plot</a>
        </td></tr></table>
    </td></tr>
    <tr><td class="px" style="padding:26px 40px 8px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        <td class="stack" width="50%" valign="top" style="padding-right:8px;">
          <div class="tile" style="background:#EEF4E7;border-radius:8px;padding:18px 18px 16px;font-family:Arial,Helvetica,sans-serif;">
            <p class="ink" style="margin:0 0 6px;font-size:16px;font-weight:bold;color:#1E3524;">Seedling swap</p>
            <p class="soft" style="margin:0;font-size:14px;line-height:21px;color:#4A5E4E;">Bring extra starts to trade. Labels and pots are at the shed.</p>
          </div>
        </td>
        <td class="stack" width="50%" valign="top" style="padding-left:8px;">
          <div class="tile" style="background:#EEF4E7;border-radius:8px;padding:18px 18px 16px;font-family:Arial,Helvetica,sans-serif;">
            <p class="ink" style="margin:0 0 6px;font-size:16px;font-weight:bold;color:#1E3524;">Volunteer shifts</p>
            <p class="soft" style="margin:0;font-size:14px;line-height:21px;color:#4A5E4E;">We need six people for setup at 8:30. To sign up, <a href="https://fernwood-garden.example/volunteer?utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=spring-2026">click here</a>.</p>
          </div>
        </td>
      </tr></table>
    </td></tr>
    <tr><td class="px" style="padding:18px 40px 30px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:23px;color:#2A3B2E;" >
      <p class="ink" style="margin:0;">Parking is on Alder Street. Here&rsquo;s a <a href="http://maps.fernwood-garden.example/directions">map of the entrances</a>, and the calendar invite is attached.</p>
    </td></tr>
  </table>
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="container" style="width:600px;max-width:600px;">
    <tr><td class="px soft" align="center" style="padding:22px 40px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:19px;color:#6B7F6E;">
      <img src="https://images.fernwood-garden.example/badges/green-spaces-member.png" width="96" height="32" alt="Green Spaces Network member" style="display:block;margin:0 auto 12px;border:0;font-size:11px;color:#6B7F6E;">
      Fernwood Community Garden &middot; 2140 Fernwood Ave &middot; Springfield<br>
      You&rsquo;re receiving this because you signed up at the garden.<br>
      <a href="https://fernwood-garden.example/preferences?u=4471" style="color:#6B7F6E;">Email preferences</a> &middot; <a href="https://fernwood-garden.example/unsubscribe?u=4471" style="color:#6B7F6E;">Unsubscribe</a>
    </td></tr>
  </table>
</td></tr>
</table>
</body>
</html>`;

  const text = `Spring Planting Day is almost here
Saturday, April 11 · 9 am–1 pm

Hi {{first_name}},

The beds are turned and the compost is ready. Come help us put in this year's tomatoes, beans and pollinator flowers. New gardeners are welcome; we'll pair you with someone who has done this before.

Reserve a plot: https://fernwood-garden.example/plots

Seedling swap — bring extra starts to trade.
Volunteer shifts — we need six people for setup at 8:30: https://fernwood-garden.example/volunteer

Parking is on Alder Street. Map: http://maps.fernwood-garden.example/directions

Fernwood Community Garden · 2140 Fernwood Ave · Springfield
Unsubscribe: https://fernwood-garden.example/unsubscribe?u=4471
`;

  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fernwood Community Garden//EN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', 'UID:planting-day-2026@fernwood-garden.example', 'DTSTAMP:20260318T143000Z',
    'DTSTART:20260411T140000Z', 'DTEND:20260411T180000Z', 'SUMMARY:Spring Planting Day',
    'LOCATION:Fernwood Community Garden', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');

  const b64 = s => {
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/.{76}/g, '$&\r\n');
  };

  // [what round 1 says, what round 2 says]. Each has to be in round 1 word for word.
  const HTML_EDITS = [
    ['9 am&ndash;1 pm', '9 am&ndash;2 pm'],
    ['Hi {{first_name}},', 'Hi Alex,'],
    ['New gardeners are welcome; we&rsquo;ll pair you with someone who has done this before.', 'New gardeners are welcome. We&rsquo;ll pair you with someone who knows the beds.'],
    [`<img src="${heroUri(1)}"`, `<img src="${heroUri(2)}" alt="Rows of seedlings under a low sun"`],
    ['.example/plots?', '.example/plots/reserve?'],
    [' Labels and pots are at the shed.', ''],
    ['click here</a>', 'choose a shift</a>'],
    ['http://maps.', 'https://maps.'],
    ['and the calendar invite is attached.</p>', 'and the calendar invite is attached.</p>\n      <p class="ink" style="margin:12px 0 0;">If it rains, we&rsquo;ll meet on Sunday, April 12 instead.</p>'],
    ['class="btn" style="background:#2F6B3B;', 'class="btn" style="background:#C2571A;'],
  ];
  const TEXT_EDITS = [
    ['9 am–1 pm', '9 am–2 pm'],
    ['Hi {{first_name}},', 'Hi Alex,'],
    ['New gardeners are welcome; we\'ll pair you with someone who has done this before.', 'New gardeners are welcome. We\'ll pair you with someone who knows the beds.'],
    ['.example/plots', '.example/plots/reserve'],
    ['http://maps.', 'https://maps.'],
  ];
  const edit = (s, edits) => edits.reduce((r, [from, to]) => r.replace(from, () => to), s);

  const eml = m => [
    'Return-Path: <bounce-4471@mail.fernwood-garden.example>',
    'Received: from mail.fernwood-garden.example (mail.fernwood-garden.example [192.0.2.25])',
    '\tby mx.example.com with ESMTPS id 7Hq2Lk; Wed, 18 Mar 2026 09:30:04 -0500',
    'Received: from app-3.fernwood-garden.example by mail.fernwood-garden.example',
    '\twith ESMTP id k81Pq; Wed, 18 Mar 2026 09:30:01 -0500',
    'Authentication-Results: mx.example.com; spf=pass smtp.mailfrom=mail.fernwood-garden.example;',
    ' dkim=pass header.d=fernwood-garden.example; dmarc=pass header.from=fernwood-garden.example',
    'From: Fernwood Community Garden <hello@fernwood-garden.example>',
    'To: Alex Rivera <alex.rivera@example.com>',
    m.subject,
    'Date: ' + m.date,
    'Message-ID: <spring-2026.4471@fernwood-garden.example>',
    'List-Unsubscribe: <https://fernwood-garden.example/unsubscribe?u=4471>, <mailto:unsubscribe@fernwood-garden.example>',
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'X-Mailer: Fernwood Newsletter 2.4',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="fw-mixed-01"',
    '',
    '--fw-mixed-01',
    'Content-Type: multipart/alternative; boundary="fw-alt-01"',
    '',
    '--fw-alt-01',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(m.text),
    '--fw-alt-01',
    'Content-Type: multipart/related; boundary="fw-rel-01"; type="text/html"',
    '',
    '--fw-rel-01',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    m.html,
    '--fw-rel-01',
    'Content-Type: image/svg+xml; name="fernwood-logo.svg"',
    'Content-Transfer-Encoding: base64',
    'Content-ID: <logo.fernwood@example>',
    'Content-Disposition: inline; filename="fernwood-logo.svg"',
    '',
    b64(logoSvg),
    '--fw-rel-01--',
    '',
    '--fw-alt-01--',
    '',
    '--fw-mixed-01',
    'Content-Type: text/calendar; charset=utf-8; method=PUBLISH; name="planting-day.ics"',
    'Content-Disposition: attachment; filename="planting-day.ics"',
    'Content-Transfer-Encoding: base64',
    '',
    b64(ics),
    '--fw-mixed-01--',
    '',
  ].join('\r\n');

  const file = (name, m) => ({ name, bytes: () => new TextEncoder().encode(eml(m)) });
  root.MailSample = {
    rounds: [
      file('fernwood-spring-newsletter.eml', {
        subject: 'Subject: =?UTF-8?Q?Spring_Planting_Day_is_almost_here_=F0=9F=8C=B1?=', date: 'Wed, 18 Mar 2026 09:30:00 -0500', html, text,
      }),
      file('fernwood-spring-newsletter-r2.eml', {
        subject: 'Subject: =?UTF-8?Q?Spring_Planting_Day_is_Saturday_=F0=9F=8C=B1?=', date: 'Fri, 20 Mar 2026 14:05:00 -0500',
        html: edit(html, HTML_EDITS).split('utm_campaign=spring-2026').join('utm_campaign=planting-day'), text: edit(text, TEXT_EDITS),
      }),
    ],
  };
})(typeof self !== 'undefined' ? self : this);
