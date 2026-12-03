/*
 * Mail Inspector — analysis.
 *
 *  • analyze()      links, images, preview text and facts about the HTML
 *  • buildChecks()  the QA checklist (deliverability, content, accessibility, rendering)
 *  • headerInfo()   SPF / DKIM / DMARC results and the Received delivery path
 *  • renderDoc()    the sanitised document shown in the preview iframe
 *  • highlightHtml(), htmlToText(), textToHtml()
 *
 * analyze/renderDoc/htmlToText need DOMParser (browser). The rest also runs in Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./mime.js'));
  else root.Inspect = factory(root.Mime);
})(typeof self !== 'undefined' ? self : this, function (Mime) {
  'use strict';

  const GMAIL_CLIP = 102 * 1024;

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function utf8Length(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  /* ── Headers: authentication + delivery path ────────────────────────── */

  function parseReceived(v) {
    const semi = v.lastIndexOf(';');
    const body = semi >= 0 ? v.slice(0, semi) : v;
    const grab = re => (re.exec(body) || [])[1] || '';
    return {
      from: grab(/\bfrom\s+([^\s;()]+)/i),
      by: grab(/\bby\s+([^\s;()]+)/i),
      with: grab(/\bwith\s+([^\s;()]+)/i),
      ip: grab(/\[((?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]*:[0-9a-f:.]+)\]/i),
      date: semi >= 0 ? Mime.parseDate(v.slice(semi + 1)) : '',
      raw: v,
    };
  }

  function headerInfo(headers) {
    const all = n => headers.filter(h => h.name.toLowerCase() === n).map(h => h.value);
    const auth = {};
    for (const v of all('authentication-results')) {
      for (const part of v.split(';')) {
        const m = /^\s*(spf|dkim|dmarc|arc)\s*=\s*([a-z]+)\b\s*(.*)$/i.exec(part);
        if (m && !auth[m[1].toLowerCase()]) auth[m[1].toLowerCase()] = { result: m[2].toLowerCase(), detail: m[3].trim() };
      }
    }
    if (!auth.spf) {
      const rs = all('received-spf')[0];
      const m = rs && /^\s*([a-z]+)/i.exec(rs);
      if (m) auth.spf = { result: m[1].toLowerCase(), detail: rs.slice(m[0].length).trim() };
    }
    const hops = all('received').map(parseReceived).reverse();
    let prev = null;
    for (const h of hops) {
      const t = h.date ? Date.parse(h.date) : NaN;
      h.delay = prev != null && !isNaN(t) ? Math.round((t - prev) / 1000) : null;
      if (!isNaN(t)) prev = t;
    }
    const first = n => all(n)[0] || '';
    return {
      auth, hops,
      listUnsubscribe: first('list-unsubscribe'),
      listUnsubscribePost: first('list-unsubscribe-post'),
      returnPath: first('return-path'),
      mailer: first('x-mailer') || first('user-agent'),
    };
  }

  /* ── Source view highlighter (returns one HTML string per source line) ─ */

  function highlightHtml(src) {
    const lines = [];
    let buf = '';
    const emit = (cls, text) => {
      const parts = text.split('\n');
      parts.forEach((p, i) => {
        if (i > 0) { lines.push(buf); buf = ''; }
        if (p) buf += cls ? `<span class="${cls}">${escHtml(p)}</span>` : escHtml(p);
      });
    };
    const emitText = text => {
      let last = 0, m;
      const re = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi;
      while ((m = re.exec(text))) { emit('', text.slice(last, m.index)); emit('e', m[0]); last = re.lastIndex; }
      emit('', text.slice(last));
    };
    const emitTag = tag => {
      if (/^<[!?]/.test(tag)) { emit('d', tag); return; }
      const m = /^<\/?[^\s>\/]*/.exec(tag);
      emit('t', m[0]);
      const re = /(\s+)|([^\s=>\/"']+)(?:(\s*=\s*)("[^"]*"?|'[^']*'?|[^\s>]+))?|(\/?>)|([\s\S])/g;
      re.lastIndex = m[0].length;
      let a;
      while ((a = re.exec(tag))) {
        if (a[1]) emit('', a[1]);
        else if (a[2]) { emit('a', a[2]); if (a[3]) { emit('', a[3]); emit('v', a[4] || ''); } }
        else if (a[5]) emit('t', a[5]);
        else emit('', a[6]);
      }
    };
    const n = src.length;
    let i = 0;
    while (i < n) {
      if (src.startsWith('<!--', i)) {
        const e = src.indexOf('-->', i + 4);
        const j = e < 0 ? n : e + 3;
        emit('c', src.slice(i, j));
        i = j;
        continue;
      }
      if (src[i] === '<' && /[a-zA-Z\/!?]/.test(src[i + 1] || '')) {
        let j = i + 1, q = null, lastSig = '';
        while (j < n) {
          const c = src[j];
          if (q) { if (c === q) q = null; }
          else if ((c === '"' || c === "'") && lastSig === '=') q = c;
          else if (c === '>') break;
          if (!/\s/.test(c)) lastSig = c;
          j++;
          if (q && j - i > 20000) { j = src.indexOf('>', i); if (j < 0) j = n; break; }
        }
        const tag = src.slice(i, Math.min(n, j + 1));
        i = j + 1;
        emitTag(tag);
        const raw = /^<(style|script)\b/i.exec(tag);
        if (raw && !/\/>$/.test(tag)) {
          const close = src.toLowerCase().indexOf('</' + raw[1].toLowerCase(), i);
          const k = close < 0 ? n : close;
          emit('css', src.slice(i, k));
          i = k;
        }
        continue;
      }
      let j = src.indexOf('<', i + 1);
      if (j < 0) j = n;
      emitText(src.slice(i, j));
      i = j;
    }
    lines.push(buf);
    return lines;
  }

  /* ── DOM helpers ────────────────────────────────────────────────────── */

  const SKIP_TEXT = new Set(['STYLE', 'SCRIPT', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD']);
  const INVISIBLE = /[͏­​-‍⁠﻿᠎]/;

  function hiddenByStyle(el) {
    for (let e = el; e && e.nodeType === 1 && e.nodeName !== 'BODY' && e.nodeName !== 'HTML'; e = e.parentElement) {
      if (e.hasAttribute('hidden')) return true;
      const s = (e.getAttribute('style') || '').toLowerCase().replace(/\s+/g, '');
      if (/display:none|visibility:hidden|mso-hide:all|max-height:0(?![.\d])|opacity:0(?![.\d])|font-size:0(?![.\d])|(?:^|;)height:0(?![.\d])/.test(s)) return true;
      const cls = ((e.getAttribute('class') || '') + ' ' + (e.id || '')).toLowerCase();
      if (/preheader|preview-?text/.test(cls)) return true;
    }
    return false;
  }

  function textOf(el) { return (el.textContent || '').replace(/[\s ]+/g, ' ').replace(new RegExp(INVISIBLE.source, 'g'), '').trim(); }

  function num(v) {
    if (v == null) return null;
    const m = /^\s*(\d+(?:\.\d+)?)\s*(px)?\s*$/i.exec(String(v));
    return m ? parseFloat(m[1]) : null;
  }
  function styleNum(el, prop) {
    const m = new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*(\\d+(?:\\.\\d+)?)px', 'i').exec(el.getAttribute('style') || '');
    return m ? parseFloat(m[1]) : null;
  }

  // What an inbox list shows next to the subject: the first text in the body,
  // including hidden preheaders, until "&zwnj;&nbsp;" filler pushes the rest out.
  function previewText(doc) {
    const body = doc.body;
    if (!body) return { text: '', hidden: false };
    const walker = doc.createTreeWalker(body, 4 /* SHOW_TEXT */);
    let text = '', hidden = false, started = false, filler = 0;
    outer: for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      let skip = false;
      for (let p = n.parentNode; p && p !== body; p = p.parentNode) if (SKIP_TEXT.has(p.nodeName)) { skip = true; break; }
      if (skip) continue;
      const raw = n.nodeValue;
      if (!started) {
        if (!raw.replace(/[\s ]/g, '').replace(new RegExp(INVISIBLE.source, 'g'), '')) continue;
        started = true;
        hidden = hiddenByStyle(n.parentNode);
      }
      for (const ch of raw) {
        if (INVISIBLE.test(ch) || ch === ' ') {
          filler++;
          if (filler >= 6 && text.trim()) break outer;
          // A lone &nbsp; still separates words ("Friday&nbsp;at noon").
          if (ch === ' ' && text && !text.endsWith(' ')) text += ' ';
          continue;
        }
        if (/\s/.test(ch)) { if (text && !text.endsWith(' ')) text += ' '; continue; }
        filler = 0;
        text += ch;
        if (text.length > 220) break outer;
      }
      if (text && !text.endsWith(' ')) text += ' ';
    }
    return { text: text.replace(/\s+/g, ' ').trim().slice(0, 200), hidden };
  }

  const MERGE_RE = /\{\{[^{}\n]{1,60}\}\}|\{%[^%\n]{1,80}%\}|\*\|[A-Za-z0-9_:\-]{1,40}\|\*|%%[^%\n\s][^%\n]{0,60}%%|\$\{[^}\n]{1,60}\}|\[\[[A-Za-z0-9_ .\-]{1,40}\]\]/g;
  const VAGUE = new Set(['click here', 'here', 'click', 'more', 'read more', 'learn more', 'link', 'this link', 'this',
    'go', 'details', 'more info', 'info', 'continue', 'view', 'see more', 'find out more', 'click this link', 'tap here', 'download']);

  function findMerge(str, where, out) {
    if (!str) return;
    const m = String(str).match(MERGE_RE);
    if (m) for (const tag of m) if (!out.some(x => x.tag === tag)) out.push({ tag, where });
  }

  /* ── Analysis ───────────────────────────────────────────────────────── */

  function analyze(msg) {
    const html = msg.html || '';
    const a = {
      hasHtml: !!html.trim(),
      htmlBytes: utf8Length(html),
      textBytes: utf8Length(msg.text || ''),
      preview: { text: '', hidden: false },
      links: [], images: [], merge: [],
      lang: '', title: '', viewport: false,
      tables: { total: 0, layout: 0, presentation: 0 },
      dark: { styles: false, meta: '' },
      hasPlainText: !!(msg.text || '').trim(),
      words: 0,
    };
    findMerge(msg.subject, 'subject', a.merge);
    if (!a.hasHtml) {
      const t = (msg.text || '').replace(/\s+/g, ' ').trim();
      a.preview = { text: t.slice(0, 200), hidden: false };
      a.words = t ? t.split(' ').length : 0;
      findMerge(msg.text, 'body', a.merge);
      return a;
    }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    a.preview = previewText(doc);
    a.lang = (doc.documentElement.getAttribute('lang') || (doc.body && doc.body.getAttribute('lang')) || '').trim();
    a.title = (doc.title || '').trim();
    a.viewport = !!doc.querySelector('meta[name="viewport" i]');
    const csMeta = doc.querySelector('meta[name="color-scheme" i], meta[name="supported-color-schemes" i]');
    const css = html + (msg.bundle && msg.bundle.css ? msg.bundle.css : ''); // a zip's linked stylesheets
    a.dark = {
      styles: /prefers-color-scheme\s*:\s*dark/i.test(css) || /\[data-ogs[cb]\]/i.test(css),
      meta: csMeta ? (csMeta.getAttribute('content') || '') : '',
    };

    const linkEls = [...doc.querySelectorAll('a[href], area[href]')];
    const linkIndex = new Map(linkEls.map((el, i) => [el, i]));
    a.links = linkEls.map((el, i) => {
      const href = (el.getAttribute('href') || '').trim();
      const img = el.querySelector('img');
      const text = textOf(el);
      const imgAlt = img ? (img.getAttribute('alt') || '').trim() : '';
      let kind = 'other', host = '', utm = [];
      const low = href.toLowerCase();
      if (!href || href === '#') kind = 'empty';
      else if (/^(javascript|vbscript):/.test(low)) kind = 'script';
      else if (low.startsWith('mailto:')) kind = 'mailto';
      else if (low.startsWith('tel:') || low.startsWith('sms:')) kind = 'tel';
      else if (href[0] === '#') kind = 'anchor';
      else if (/^https?:/.test(low)) {
        kind = low.startsWith('https:') ? 'https' : 'http';
        try {
          const u = new URL(href);
          host = u.hostname;
          utm = [...u.searchParams].filter(([k]) => /^utm_/i.test(k)).map(([k, v]) => [k.slice(4).toLowerCase(), v]);
        } catch (e) { /* unparseable */ }
      }
      const merge = [];
      let decoded = href;
      try { decoded = decodeURI(href); } catch (e) { /* keep */ }
      findMerge(decoded, 'link', merge);
      merge.forEach(m => { if (!a.merge.some(x => x.tag === m.tag)) a.merge.push(m); });
      const label = text || (imgAlt ? imgAlt : '');
      const vague = VAGUE.has(text.toLowerCase().replace(/[.!?:»›>→\s]+$/g, '').trim());
      return {
        i, href, text, imgAlt, hasImage: !!img, kind, host, utm, vague,
        noName: !label && !(el.getAttribute('aria-label') || el.getAttribute('title')),
        merge: merge.length > 0,
        hidden: hiddenByStyle(el),
        unsubscribe: /unsubscribe|opt[\s-]?out|manage (your )?(email )?preferences/i.test(text + ' ' + href),
      };
    });

    a.images = [...doc.querySelectorAll('img')].map((el, i) => {
      const src = (el.getAttribute('src') || '').trim();
      const alt = el.hasAttribute('alt') ? el.getAttribute('alt') : null;
      const w = num(el.getAttribute('width')), h = num(el.getAttribute('height'));
      const sw = styleNum(el, 'width'), sh = styleNum(el, 'height');
      const width = w != null ? w : sw, height = h != null ? h : sh;
      const low = src.toLowerCase();
      const scheme = !src ? 'none' : low.startsWith('cid:') ? 'cid' : low.startsWith('data:') ? 'data'
        : low.startsWith('https:') ? 'https' : low.startsWith('http:') ? 'http'
          : !/^[a-z][a-z0-9+.-]*:/.test(low) && !low.startsWith('//') && !/\{\{|\*\||%%|\$\{/.test(low) ? 'relative' : 'other';
      const link = el.closest('a[href]');
      findMerge(src, 'image', a.merge);
      return {
        i, src, alt, width, height, widthAttr: w != null, scheme,
        pixel: (width != null && width <= 3 && height != null && height <= 3),
        hidden: hiddenByStyle(el),
        link: link && linkIndex.has(link) ? linkIndex.get(link) : -1,
      };
    });

    const tables = [...doc.querySelectorAll('table')];
    a.tables.total = tables.length;
    for (const t of tables) {
      if (t.querySelector('th, caption')) continue;
      a.tables.layout++;
      if (/^(presentation|none)$/i.test(t.getAttribute('role') || '')) a.tables.presentation++;
    }

    const bodyText = [];
    if (doc.body) {
      const w = doc.createTreeWalker(doc.body, 4);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        if (n.parentNode && SKIP_TEXT.has(n.parentNode.nodeName)) continue;
        bodyText.push(n.nodeValue);
      }
    }
    const flat = bodyText.join(' ').replace(/[\s ]+/g, ' ').trim();
    a.words = flat ? flat.split(' ').length : 0;
    findMerge(flat, 'body', a.merge);
    return a;
  }

  /* ── Checks ─────────────────────────────────────────────────────────── */

  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const quote = s => `“${s}”`;
  const listOf = (items, n = 4) => {
    const shown = items.slice(0, n).map(quote);
    if (items.length > n) shown.push(`${items.length - n} more`);
    return shown.length > 1 ? shown.slice(0, -1).join(', ') + ' and ' + shown[shown.length - 1] : shown[0] || '';
  };

  /**
   * a: analyze() result, msg: parsed message, hi: headerInfo(), rt: runtime image
   * data from the rendered preview ({ ready, images: [{ broken, natural, shown }] }).
   */
  function buildChecks(a, msg, hi, rt) {
    const C = [];
    const add = (cat, level, title, detail, refs) => C.push({ cat, level, title, detail: detail || '', refs: refs || null });
    const isMail = msg.kind !== 'html';

    // Deliverability
    if (a.hasHtml) {
      const size = fmtSize(a.htmlBytes);
      if (a.htmlBytes >= GMAIL_CLIP) add('Deliverability', 'error', 'Gmail will clip this email', `The HTML is ${size}. Gmail cuts messages off after 102 KB and hides the rest behind a “View entire message” link, which can include your footer and unsubscribe link.`);
      else if (a.htmlBytes >= 90 * 1024) add('Deliverability', 'warn', 'Close to Gmail’s clipping limit', `The HTML is ${size}. Gmail clips at 102 KB, and personalization or link tracking can push it over.`);
      else add('Deliverability', 'pass', `HTML size ${size}`, 'Under Gmail’s 102 KB clipping limit.');
    }
    const unsubLink = a.links.find(l => l.unsubscribe);
    if (unsubLink || hi.listUnsubscribe) {
      const bits = [];
      if (unsubLink) bits.push(`Link: ${quote(unsubLink.text || unsubLink.href)}.`);
      if (hi.listUnsubscribe) bits.push(`List-Unsubscribe header present${hi.listUnsubscribePost ? ' with one-click support' : ', but no List-Unsubscribe-Post (one-click) header'}.`);
      add('Deliverability', 'pass', 'Unsubscribe option found', bits.join(' '), unsubLink ? { type: 'link', idx: [unsubLink.i] } : null);
    } else if (a.hasHtml || isMail) {
      add('Deliverability', 'info', 'No unsubscribe link found', 'Bulk and marketing email needs a visible unsubscribe link, and Gmail and Yahoo require a one-click List-Unsubscribe header from bulk senders. Ignore this for one-to-one messages.');
    }
    if (msg.kind === 'eml' && a.hasHtml) {
      if (a.hasPlainText) add('Deliverability', 'pass', 'Has a plain-text version', fmtSize(a.textBytes) + ' text/plain part.');
      else add('Deliverability', 'info', 'No plain-text version', 'Some clients, screen readers and spam filters use the text/plain part. Most email platforms can generate one for you.');
    }
    const auth = hi.auth || {};
    const mechs = ['spf', 'dkim', 'dmarc'].filter(k => auth[k]);
    if (mechs.length) {
      const bad = mechs.filter(k => auth[k].result !== 'pass');
      if (bad.length) add('Deliverability', 'warn', `Authentication: ${bad.map(k => `${k.toUpperCase()} ${auth[k].result}`).join(', ')}`, 'The receiving server recorded this in Authentication-Results. Failing checks make spam filtering or rejection more likely. See the Headers tab for details.');
      else add('Deliverability', 'pass', `${mechs.map(k => k.toUpperCase()).join(', ')} passed`, 'From the receiving server’s Authentication-Results header.');
    }

    // Content
    if (!msg.subject || !msg.subject.trim()) add('Content', 'warn', 'No subject line');
    else if ([...msg.subject].length > 70) add('Content', 'info', `Long subject (${[...msg.subject].length} characters)`, 'Phones usually show 35–45 characters of a subject. Put the important words first.');
    else add('Content', 'pass', `Subject length OK (${[...msg.subject].length} characters)`);
    if (a.merge.length) {
      add('Content', 'warn', `Unfilled merge ${a.merge.length === 1 ? 'tag' : 'tags'}`,
        `Found ${a.merge.slice(0, 4).map(m => `${m.tag} (${m.where})`).join(', ')}. Personalization didn’t run, or this is a template.`,
        (() => { const idx = a.links.filter(l => l.merge).map(l => l.i); return idx.length ? { type: 'link', idx } : null; })());
    } else add('Content', 'pass', 'No unfilled merge tags');
    if (a.hasHtml) {
      if (a.preview.text) add('Content', 'pass', a.preview.hidden ? 'Has hidden preheader text' : 'Preview text comes from the body', quote(a.preview.text.slice(0, 110) + (a.preview.text.length > 110 ? '…' : '')) + (a.preview.hidden ? '' : ' A hidden preheader lets you choose what the inbox shows.'));
      else add('Content', 'info', 'No preview text', 'Inbox lists show the first text in the email next to the subject. Add a short hidden preheader.');
      const empty = a.links.filter(l => l.kind === 'empty' || l.kind === 'script');
      if (empty.length) add('Content', 'warn', `${plural(empty.length, 'link goes', 'links go')} nowhere`, 'Links with an empty href, “#” or javascript: don’t work in email clients.', { type: 'link', idx: empty.map(l => l.i) });
      const httpImgs = a.images.filter(i => i.scheme === 'http');
      if (httpImgs.length) add('Content', 'warn', `${plural(httpImgs.length, 'image uses', 'images use')} http://`, 'Some clients block or flag images that aren’t served over https.', { type: 'image', idx: httpImgs.map(i => i.i) });
      const httpLinks = a.links.filter(l => l.kind === 'http');
      if (httpLinks.length) add('Content', 'info', `${plural(httpLinks.length, 'link uses', 'links use')} http://`, 'Browsers may show a “not secure” warning. Use https where the site supports it.', { type: 'link', idx: httpLinks.map(l => l.i) });
      // Files next to the HTML: a zip with index.html and its assets, or relative paths without them.
      const relImgs = a.images.filter(i => i.scheme === 'relative');
      const b = msg.bundle;
      const missingRefs = new Set(b ? b.missing.map(m => m.ref) : []);
      // Images that other checks already explain aren't reported again as "didn't load".
      const covered = new Set((b ? a.images.filter(i => missingRefs.has(i.src)) : relImgs).map(i => i.i));
      a.images.forEach(i => { if (/\{\{|\{%|\*\||%%|\$\{/.test(i.src)) covered.add(i.i); });
      if (b) {
        if (b.missing.length) {
          add('Content', 'error', `${plural(b.missing.length, 'file is', 'files are')} missing from the zip`,
            `The HTML points to ${listOf(b.missing.map(m => m.ref))}, but ${b.missing.length === 1 ? 'it isn’t' : 'they aren’t'} in the zip. Check the spelling and the folder.`,
            covered.size ? { type: 'image', idx: [...covered] } : null);
        } else if (b.used.length) {
          add('Content', 'pass', 'Every file the HTML uses is in the zip', `${plural(b.used.length, 'file')} found.`);
        }
        if (b.caseMismatch.length) {
          add('Content', 'warn', 'File names differ in upper and lower case',
            b.caseMismatch.slice(0, 3).map(m => `${quote(m.ref)} is ${quote(m.actual)} in the zip`).join('; ') +
            '. That works on Windows and Mac, but web servers and most email platforms treat them as different files, so these break once they’re uploaded.');
        }
        if (relImgs.length) {
          add('Content', 'info', `${plural(relImgs.length, 'image uses a relative path', 'images use relative paths')}`,
            'They load from the zip here. Before sending, the images have to be hosted and these paths replaced with full https:// URLs. Some email platforms do this when you import a zip.',
            { type: 'image', idx: relImgs.map(i => i.i) });
        }
        if (b.unused.length) {
          add('Content', 'info', `${plural(b.unused.length, 'file in the zip isn’t', 'files in the zip aren’t')} used`,
            `Nothing in the HTML points to ${listOf(b.unused)}.`);
        }
      } else if (relImgs.length) {
        add('Content', 'warn', `${plural(relImgs.length, 'image uses a relative path', 'images use relative paths')}`,
          `Paths like ${quote(relImgs[0].src)} only work next to their files, so these images won’t show in an email. To preview them, open the zip or folder that has the HTML and its assets.`,
          { type: 'image', idx: relImgs.map(i => i.i) });
      }
      if (rt && rt.ready && rt.imagesOn) {
        const broken = a.images.filter(i => rt.images[i.i] && rt.images[i.i].broken && !covered.has(i.i));
        if (broken.length) add('Content', 'error', `${plural(broken.length, 'image', 'images')} didn’t load`, 'Recipients will see an empty box or alt text. Check that the URLs are public and spelled right.', { type: 'image', idx: broken.map(i => i.i) });
        else if (a.images.length && !covered.size) add('Content', 'pass', 'All images loaded');
      }
    }

    // Accessibility
    if (a.hasHtml) {
      const content = a.images.filter(i => !i.pixel && !i.hidden);
      const noAlt = content.filter(i => i.alt === null);
      if (noAlt.length) add('Accessibility', 'warn', `${plural(noAlt.length, 'image has', 'images have')} no alt text`, 'Screen readers may read out the file name instead, and the image is blank when images are blocked. Use alt="" for decorative images.', { type: 'image', idx: noAlt.map(i => i.i) });
      else if (content.length) add('Accessibility', 'pass', 'Every image has alt text');
      const nameless = a.links.filter(l => l.noName && !l.hidden && l.kind !== 'empty');
      if (nameless.length) add('Accessibility', 'warn', `${plural(nameless.length, 'link has', 'links have')} no text`, 'These links wrap an image with empty alt text, so screen readers announce only the URL.', { type: 'link', idx: nameless.map(l => l.i) });
      const vague = a.links.filter(l => l.vague);
      if (vague.length) add('Accessibility', 'info', `Vague link text: ${[...new Set(vague.map(l => quote(l.text)))].slice(0, 3).join(', ')}`, 'Screen-reader users often jump from link to link. Say where the link goes, like “Register for the workshop”.', { type: 'link', idx: vague.map(l => l.i) });
      if (!a.lang) add('Accessibility', 'info', 'No language set', 'Add lang="en" (or the right language) to the <html> tag so screen readers pronounce the text correctly.');
      else add('Accessibility', 'pass', `Language set (${a.lang})`);
      const missing = a.tables.layout - a.tables.presentation;
      if (missing > 0) add('Accessibility', 'info', `${missing} of ${plural(a.tables.layout, 'layout table')} lack role="presentation"`, 'Without it, some screen readers announce the rows and columns of layout tables.');
      else if (a.tables.layout) add('Accessibility', 'pass', 'Layout tables use role="presentation"');
    }

    // Rendering
    if (a.hasHtml) {
      if (!a.viewport) add('Rendering', 'info', 'No viewport meta tag', 'Without <meta name="viewport" content="width=device-width">, some phone apps show the email zoomed out.');
      else add('Rendering', 'pass', 'Has a viewport meta tag');
      const noWidth = a.images.filter(i => !i.widthAttr && !i.pixel && i.scheme !== 'none');
      if (noWidth.length) add('Rendering', 'info', `${plural(noWidth.length, 'image has', 'images have')} no width attribute`, 'Outlook for Windows ignores CSS widths on images and shows them at full size. Set the width attribute too.', { type: 'image', idx: noWidth.map(i => i.i) });
      if (a.dark.styles) add('Rendering', 'pass', 'Has dark-mode styles', 'Uses prefers-color-scheme' + (a.dark.meta ? ` and declares color-scheme: ${a.dark.meta}.` : '.') + ' Compare the Dark and Inverted previews.');
      else add('Rendering', 'info', 'No dark-mode styles', 'Outlook and the Gmail apps may invert the colors on their own. Check the Inverted preview for unreadable text or logos.');
      if (rt && rt.ready && rt.imagesOn) {
        const up = a.images.filter(i => { const r = rt.images[i.i]; return r && !r.broken && r.natural && r.shown && r.shown.w > r.natural.w * 1.05 && !i.pixel; });
        if (up.length) add('Rendering', 'info', `${plural(up.length, 'image is', 'images are')} shown larger than actual size`, 'These look blurry, especially on high-density screens. Export images at twice their display size.', { type: 'image', idx: up.map(i => i.i) });
      }
    }
    return C;
  }

  function summarize(checks) {
    const s = { error: 0, warn: 0, info: 0, pass: 0 };
    for (const c of checks) s[c.level]++;
    return s;
  }

  /* ── Rendering for the preview iframe ───────────────────────────────── */

  const NEVER = '(max-width:0px)', ALWAYS = '(min-width:0px)';
  function rewriteScheme(css, dark) {
    return css
      .replace(/\(\s*prefers-color-scheme\s*:\s*dark\s*\)/gi, dark ? ALWAYS : NEVER)
      .replace(/\(\s*prefers-color-scheme\s*:\s*light\s*\)/gi, dark ? NEVER : ALWAYS);
  }

  const INVERT_CSS = 'html{filter:invert(1) hue-rotate(180deg)!important;background:#fff!important}' +
    'img,video,picture,[background],[style*="background-image"],[style*="background:url"],[style*="background: url"]{filter:invert(1) hue-rotate(180deg)!important}' +
    'picture img,[background] img,[style*="background-image"] img,[style*="background:url"] img,[style*="background: url"] img{filter:none!important}';
  const NOWHERE = 'data:,'; // stands in for files that can't be found, so nothing is requested
  const HIGHLIGHT_CSS ='[data-mi-hl]{outline:3px solid #DD614C!important;outline-offset:2px!important;box-shadow:0 0 0 7px rgba(221,97,76,.28)!important}';

  /**
   * opts: { scheme: 'light'|'dark'|'invert', images: boolean, resolve(url) → blob URL | null }
   * Returns HTML for iframe.srcdoc: scripts and handlers removed, javascript: links
   * neutralised, cid: images resolved, color-scheme forced, CSP added.
   */
  function renderDoc(html, opts) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const dark = opts.scheme === 'dark';
    doc.querySelectorAll('script, meta[http-equiv]').forEach(el => {
      if (el.nodeName === 'SCRIPT' || /refresh|content-security-policy|set-cookie/i.test(el.getAttribute('http-equiv') || '')) el.remove();
    });
    for (const el of doc.querySelectorAll('*')) {
      for (const attr of [...el.attributes]) if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
    }
    doc.querySelectorAll('a, area').forEach(el => {
      for (const name of ['href', 'xlink:href']) {
        const v = el.getAttribute(name);
        if (v == null) continue;
        const clean = v.replace(/[\u0000- ]/g, '').toLowerCase();
        if (/^(javascript|vbscript|data):/.test(clean)) el.setAttribute(name, '#');
      }
      const href = el.getAttribute('href') || '';
      el.setAttribute('target', href.trim()[0] === '#' ? '_self' : '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    });
    doc.querySelectorAll('img[loading]').forEach(el => el.removeAttribute('loading'));

    // cid: references and, for zips, paths to files next to the HTML. A local path
    // that can't be resolved must not load at all: in the iframe it would resolve
    // against this app's own address (and could even find the app's files).
    const local = v => !!v && !/^[a-z][a-z0-9+.-]*:/i.test(v) && !v.startsWith('//') && v[0] !== '#';
    const swap = v => {
      const t = v.trim();
      const u = opts.resolve && t && !/^(data|blob|https?):/i.test(t) ? opts.resolve(t) : null;
      return u || (local(t) ? NOWHERE : null);
    };
    const fixCss = css => css.replace(/url\(\s*(['"]?)([^'")]*?)\1\s*\)/gi, (m, q, ref) => {
      const u = swap(ref);
      return u ? `url("${u}")` : m;
    });
    if (opts.stylesheet) {
      doc.querySelectorAll('link[href]').forEach(el => {
        if (!/\bstylesheet\b/i.test(el.getAttribute('rel') || '')) return;
        const css = opts.stylesheet(el.getAttribute('href'));
        if (css == null) return;
        const st = doc.createElement('style');
        st.textContent = css;
        if (el.getAttribute('media')) st.setAttribute('media', el.getAttribute('media'));
        el.replaceWith(st);
      });
    }
    doc.querySelectorAll('[src], [background], [poster], [srcset]').forEach(el => {
      for (const name of ['src', 'background', 'poster']) {
        const v = el.getAttribute(name);
        if (!v) continue;
        const u = swap(v);
        if (u) el.setAttribute(name, u);
      }
      const set = el.getAttribute('srcset');
      if (set && !/^\s*data:/i.test(set)) {
        el.setAttribute('srcset', set.split(',').map(c => {
          const parts = c.trim().split(/\s+/);
          const u = parts[0] && swap(parts[0]);
          if (u) parts[0] = u;
          return parts.join(' ');
        }).join(', '));
      }
    });
    doc.querySelectorAll('link[href]').forEach(el => { if (local(el.getAttribute('href').trim())) el.remove(); });
    doc.querySelectorAll('[style]').forEach(el => {
      const v = el.getAttribute('style');
      const n = rewriteScheme(fixCss(v), dark);
      if (n !== v) el.setAttribute('style', n);
    });
    doc.querySelectorAll('style').forEach(el => {
      const v = el.textContent;
      const n = rewriteScheme(fixCss(v), dark);
      if (n !== v) el.textContent = n;
    });
    doc.querySelectorAll('[media]').forEach(el => el.setAttribute('media', rewriteScheme(el.getAttribute('media'), dark)));

    let head = doc.head;
    if (!head) { head = doc.createElement('head'); doc.documentElement.insertBefore(head, doc.documentElement.firstChild); }
    const csp = doc.createElement('meta');
    csp.setAttribute('http-equiv', 'Content-Security-Policy');
    csp.setAttribute('content', "default-src * data: blob: 'unsafe-inline'; script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; " +
      (opts.images ? 'img-src * data: blob:' : "img-src 'none'"));
    head.insertBefore(csp, head.firstChild);
    const declaresDark = /dark/i.test(opts.colorSchemeMeta || '') || dark && opts.darkStyles;
    const style = doc.createElement('style');
    style.id = '__mail_inspector';
    style.textContent = `html{color-scheme:${dark && declaresDark ? 'dark' : 'light only'}!important}` +
      (opts.scheme === 'invert' ? INVERT_CSS : '') + HIGHLIGHT_CSS;
    head.appendChild(style);

    const dt = doc.doctype;
    const doctype = dt ? `<!DOCTYPE ${dt.name}${dt.publicId ? ` PUBLIC "${dt.publicId}"` : ''}${dt.systemId ? `${dt.publicId ? '' : ' SYSTEM'} "${dt.systemId}"` : ''}>` : '';
    return doctype + doc.documentElement.outerHTML;
  }

  function textToHtml(text) {
    const body = escHtml(text || '').replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'&]/g, u => `<a href="${u}">${u}</a>`);
    return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#fff">' +
      '<div style="font:15px/1.6 -apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Arial,sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;padding:24px 28px;color:#1d2026">' +
      body + '</div></body></html>';
  }

  /* ── Plain-text version derived from HTML ───────────────────────────── */

  const BLOCK = /^(P|DIV|TR|TABLE|H[1-6]|UL|OL|LI|BLOCKQUOTE|SECTION|ARTICLE|HEADER|FOOTER|CENTER|HR|PRE|DL|DT|DD|ADDRESS|FIGURE|FIGCAPTION|TBODY|THEAD|TFOOT|MAIN|NAV)$/;
  function htmlToText(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    let out = '';
    (function rec(node) {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) { out += c.nodeValue.replace(/[\s ]+/g, ' '); continue; }
        if (c.nodeType !== 1) continue;
        const tag = c.nodeName;
        if (SKIP_TEXT.has(tag) || hiddenByStyle(c)) continue;
        if (tag === 'BR') { out += '\n'; continue; }
        if (tag === 'IMG') { const alt = (c.getAttribute('alt') || '').trim(); if (alt) out += alt + ' '; continue; }
        if (tag === 'TD' || tag === 'TH') { rec(c); out += ' '; continue; }
        const block = BLOCK.test(tag);
        if (block) out += '\n';
        if (tag === 'LI') out += '• ';
        if (tag === 'HR') out += '———';
        rec(c);
        if (tag === 'A') {
          const href = (c.getAttribute('href') || '').trim();
          if (/^https?:/i.test(href) && !c.textContent.includes(href)) out += ` (${href})`;
        }
        if (block) out += '\n';
      }
    })(doc.body || doc.documentElement);
    return out.replace(new RegExp(INVISIBLE.source, 'g'), '').split('\n')
      .map(l => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  return { analyze, buildChecks, summarize, headerInfo, renderDoc, highlightHtml, htmlToText, textToHtml, fmtSize, escHtml, utf8Length, GMAIL_CLIP };
});
