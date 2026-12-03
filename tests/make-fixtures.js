'use strict';
// Writes the synthetic fixtures to tests/fixtures/ (handy for trying the app by hand).
const fs = require('fs');
const path = require('path');
const F = require('./fixtures.js');

const dir = path.join(__dirname, 'fixtures');
fs.mkdirSync(dir, { recursive: true });
const out = {
  'newsletter-utf8.eml': F.newsletterEml(),
  'outlook-html.msg': F.outlookHtmlMsg(),
  'outlook-rtf-only.msg': F.outlookRtfMsg(),
  'email-bundle.zip': F.emailBundleZip(),
};
for (const [name, bytes] of Object.entries(out)) {
  fs.writeFileSync(path.join(dir, name), bytes);
  console.log(`wrote tests/fixtures/${name} (${bytes.length} bytes)`);
}
