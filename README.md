# Mail Inspector

A browser-based viewer and checker for email files. Open an Outlook `.msg`, an `.eml`, a saved `.html` email, or a `.zip` with `index.html` and its assets folder (the way developer files come out of Workfront and similar tools) to see it the way recipients will, read its headers and attachments, catch common problems before it goes out, and compare it with an earlier round.

Everything runs in the browser. Files are parsed locally and kept in the browser's IndexedDB. Nothing is uploaded, and there is no server or build step.

## What it does

**Preview**
- Preview at Fit, 768, 600, 414, 375 or 320 px wide, or drag the handle to any width.
- **Dark** uses the email's own `prefers-color-scheme` CSS, as Apple Mail does. **Inverted** approximates clients that recolor email themselves, such as Outlook and the Gmail apps.
- **Images blocked** shows what people see before they load images, with alt text in place.
- Embedded `cid:` images are shown from the email's own attachments.
- Links to websites open in a new tab. Links that lead nowhere say why when you click them.
- Previews are sandboxed. Scripts, event handlers, `javascript:` links and meta refresh are removed, forms can't be sent, and a Content-Security-Policy blocks anything that slips through.

**Inspect**
- **Checks**
  - *Deliverability*: Gmail's 102 KB clipping limit, a missing unsubscribe link or `List-Unsubscribe` header, a missing plain-text part, SPF/DKIM/DMARC results.
  - *Content*: subject length, preheader text, unfilled merge tags (`{{first_name}}`, `*|FNAME|*`, `%%name%%` …), images that fail to load, links that can't work (`www.` without `https://`, typos, leftover placeholders, addresses on someone's own computer), empty and `http://` links, and buttons whose Outlook copy has a different address or label.
  - *Accessibility*: missing alt text, vague link text ("click here"), missing `lang`, layout tables without `role="presentation"`.
  - *Rendering*: viewport, image widths, and dark-mode support.
  - Click a check to jump to the element in the preview. In a sent email a leftover merge tag is a warning. In an HTML file or a zip it's only a reminder, because your email platform fills it in.
- **Links**: every link with its destination host, UTM parameters and flags, including buttons that only Outlook for Windows shows (`<v:roundrect>` inside `<!--[if mso]>`). You can copy the list as CSV.
- **Images**: every image with its alt text, displayed and actual size, and whether it loaded, plus background images from attributes, CSS and Outlook's VML.

**Compare**
- Put two rounds of the same email next to each other. Both scroll together, at desktop or phone width. Changed words, links and images are marked in both, and everything that changed is listed beside them: subject and preview text, wording, bold and other formatting, link addresses (split into website, page and each campaign code), images, alt text and attachments.
- Changes to colors, spacing and other styles, and to the plain-text part, are folded away under the list and not counted as changes.
- When an image file was replaced, the pictures themselves are compared, so you can tell a new picture from one that was only saved again.
- It also says which checks were fixed or are new, and warns when the plain-text part still has the old wording. **Copy summary** gives you the whole list as text.
- When you add another round of an email that's already in the inbox, the app offers to compare the two. It goes by file names (`Promo_R1.zip` and `Promo_R2.zip`), then subjects, then the text. You can also pick any other email yourself. A zip from the developer can be compared with the test email that was sent from it.

**Read**
- **Source**: syntax-highlighted HTML that you can copy or download.
- **Text**: the plain-text part, or a text version made from the HTML when there isn't one.
- **Headers**: authentication results, the delivery path with the delay at each hop, key headers, and every header with a filter.
- **Attachments**: save any attachment. An attached email (`.eml`, `.msg`, or one embedded in an Outlook message) can be opened in the inbox.

**Zips of HTML emails**
- Drop a `.zip` that holds `index.html` and an assets folder. The preview loads images, linked stylesheets, fonts and background images from the zip, and resolves paths like `assets/img/hero.png` or `../img/bg.png` relative to the file that uses them.
- Extra checks: files the HTML points to that aren't in the zip, names that differ only in upper/lower case (fine on Windows and Mac, broken once uploaded to a server), files in the zip that nothing uses, and a reminder that relative image paths must become hosted `https://` URLs before sending.
- If the zip was already unzipped (Safari does this by default), drop the folder or use the **Folder** button.
- A zip with several emails in it adds each one to the inbox, whether they're folders with an `index.html`, `.eml`/`.msg` files, or more zips. If one can't be read, the rest are still added.

You can also paste raw email source or HTML with Ctrl/⌘ V. Press `?` in the app for keyboard shortcuts.

## Parsing

Neither parser has dependencies (`js/mime.js`, `js/msg.js`).

- **EML / MIME**: decodes bytes per part with the declared charset; handles RFC 2047 encoded words, including words split across lines; UTF-8 headers (RFC 6532); RFC 2231 parameters (long and non-ASCII filenames); nested `multipart/alternative`, `related` and `mixed`; `message/rfc822` attachments; quoted-printable and base64. Apple Mail `.emlx` works too.
- **Outlook MSG** (and `.oft` templates): a full compound-file reader plus MAPI properties per [MS-OXMSG]. It handles Unicode and code-page (ANSI) strings, recipients with To/Cc/Bcc types, SMTP addresses for Exchange senders, inline images, and embedded messages. When a message has only an RTF body (common for messages saved from Outlook), it decompresses the RTF ([MS-OXRTFCP]) and recovers the original HTML ([MS-OXRTFEX]).
- **HTML files**: detects the charset from a BOM or `<meta charset>`, and uses `<title>` as the subject.
- **Zip** (`js/zip.js`): stored and deflated files (its own DEFLATE decoder, tested against zlib), zip64, data descriptors, UTF-8 and old DOS file names, and Mac `__MACOSX` junk skipped. The checksum of every file is verified.

## Running it

Open `index.html` in a browser, or serve the folder with any static server:

```sh
python3 -m http.server
```

It deploys to GitHub Pages as-is.

## Tests

```sh
node tests/run.js            # parsing, checks and comparison (no dependencies)
node tests/browser.js        # the preview and Compare in a real page
node tests/make-fixtures.js  # regenerate the sample files in tests/fixtures/
```

They need Node 22.2 or later (or 20.15 and later in the 20 series). The browser tests also need Playwright, which isn't part of the app: `npm install --no-save playwright && npx playwright install chromium`. The main one makes one change to an email at a time, about 90 in all, and checks that Compare reports it or, where nothing visible changed, stays quiet.

The fixtures are generated from code, so they contain no real mail. The `.msg` files are written by a small compound-file writer in `tests/lib/`, and the zips by a writer that uses Node's zlib, so the reader isn't tested against its own writer. The compressed-RTF tests include the worked examples from the [MS-OXRTFCP] specification.

## Files

```
index.html          page shell
css/app.css         styles (light and dark themes)
js/theme.js         sets the light or dark theme before the page is drawn
js/mime.js          MIME / EML / HTML parsing, charset decoding
js/msg.js           Outlook .msg: compound file, MAPI properties, compressed RTF
js/refs.js          what an email points to: links, template tags, CSS, Outlook-only code
js/zip.js           .zip reading (with DEFLATE), index.html + assets bundles
js/assets.js        an email's own files, as addresses a preview can load
js/inspect.js       analysis, checks, header info, sanitizing the preview
js/compare.js       works out what changed between two versions
js/compare-view.js  the Compare tab
js/sample.js        the built-in sample newsletter, in two rounds
js/app.js           the rest of the interface
tests/              Node and browser tests, fixture builders and fixtures
```

Emails saved by earlier versions are re-read from their original bytes the first time the new version opens.
