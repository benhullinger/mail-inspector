# Mail Inspector

A browser-based viewer and checker for email files. Open an Outlook `.msg`, an `.eml`, or a saved `.html` email to see it the way recipients will, read its headers and attachments, and catch common problems before it goes out.

Everything runs in the browser. Files are parsed locally and kept in the browser's IndexedDB. Nothing is uploaded, and there is no server or build step.

## What it does

**Preview**
- Preview at Fit, 768, 600, 414, 375 or 320 px wide, or drag the handle to any width.
- **Dark** uses the email's own `prefers-color-scheme` CSS, as Apple Mail does. **Inverted** approximates clients that recolor email themselves, such as Outlook and the Gmail apps.
- **Images blocked** shows what people see before they load images, with alt text in place.
- Embedded `cid:` images are shown from the email's own attachments.
- Previews are sandboxed. Scripts, event handlers, `javascript:` links, forms and meta refresh are removed, and a Content-Security-Policy blocks anything that slips through.

**Inspect**
- **Checks**: Gmail's 102 KB clipping limit, a missing unsubscribe link or `List-Unsubscribe` header, a missing plain-text part, SPF/DKIM/DMARC results, subject length, unfilled merge tags (`{{first_name}}`, `*|FNAME|*`, `%%name%%` …), preheader text, empty and `http://` links, images that fail to load, missing alt text, vague link text ("click here"), missing `lang`, layout tables without `role="presentation"`, viewport, image widths, and dark-mode support. Click a check to jump to the element in the preview.
- **Links**: every link with its destination host, UTM parameters and flags. You can copy the list as CSV.
- **Images**: every image with its alt text, displayed and actual size, and whether it loaded.

**Read**
- **Source**: syntax-highlighted HTML that you can copy or download.
- **Text**: the plain-text part, or a text version made from the HTML when there isn't one.
- **Headers**: authentication results, the delivery path with the delay at each hop, key headers, and every header with a filter.
- **Attachments**: save any attachment. An attached email (`.eml`, `.msg`, or one embedded in an Outlook message) can be opened in the inbox.

You can also paste raw email source or HTML with Ctrl/⌘ V. Press `?` in the app for keyboard shortcuts.

## Parsing

Neither parser has dependencies (`js/mime.js`, `js/msg.js`).

- **EML / MIME**: decodes bytes per part with the declared charset; handles RFC 2047 encoded words, including words split across lines; UTF-8 headers (RFC 6532); RFC 2231 parameters (long and non-ASCII filenames); nested `multipart/alternative`, `related` and `mixed`; `message/rfc822` attachments; quoted-printable and base64. Apple Mail `.emlx` works too.
- **Outlook MSG**: a full compound-file reader plus MAPI properties per [MS-OXMSG]. It handles Unicode and code-page (ANSI) strings, recipients with To/Cc/Bcc types, SMTP addresses for Exchange senders, inline images, and embedded messages. When a message has only an RTF body (common for messages saved from Outlook), it decompresses the RTF ([MS-OXRTFCP]) and recovers the original HTML ([MS-OXRTFEX]).
- **HTML files**: detects the charset from a BOM or `<meta charset>`, and uses `<title>` as the subject.

## Running it

Open `index.html` in a browser, or serve the folder with any static server:

```sh
python3 -m http.server
```

It deploys to GitHub Pages as-is.

## Tests

```sh
node tests/run.js            # parser and analysis tests (no dependencies)
node tests/make-fixtures.js  # regenerate the sample files in tests/fixtures/
```

The fixtures are generated from code, so they contain no real mail. The `.msg` files are written by a small compound-file writer in `tests/lib/`. The compressed-RTF tests include the worked examples from the [MS-OXRTFCP] specification.

## Files

```
index.html          page shell
css/app.css         styles (light and dark themes)
js/mime.js          MIME / EML / HTML parsing, charset decoding
js/msg.js           Outlook .msg: compound file, MAPI properties, compressed RTF
js/inspect.js       analysis, checks, header info, sanitizing the preview
js/sample.js        the built-in sample newsletter
js/app.js           the interface
tests/              Node test runner, fixture builders and fixtures
```

Emails saved by earlier versions are re-read from their original bytes the first time the new version opens.
