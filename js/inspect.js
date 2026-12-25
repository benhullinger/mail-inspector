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
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./mime.js'), require('./refs.js'));
  else root.Inspect = factory(root.Mime, root.Refs);
})(typeof self !== 'undefined' ? self : this, function (Mime, Refs) {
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

  /* ── What's hidden ──────────────────────────────────────────────────── */

  const SKIP_TEXT = new Set(['STYLE', 'SCRIPT', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'style', 'script', 'title', 'desc', 'metadata']); // lowercase inside an <svg>
  const INVISIBLE = /[\u034f\u00ad\u200b-\u200f\u2060\ufeff\u180e]/;

  const isZero = v => v != null && parseFloat(v) === 0;
  const asMap = decls => Object.fromEntries(decls.map(([k, v]) => [k, v.toLowerCase()]));

  // Do these styles hide an element from everyone? A height of 0 only does together with
  // overflow:hidden. Two things are left out on purpose: font-size:0, which on a table cell
  // just closes the gaps between columns (MJML does this), and mso-hide:all, which hides
  // only in Outlook for Windows.
  function hides(d) {
    if (d.display === 'none' || d.visibility === 'hidden' || d.visibility === 'collapse' || isZero(d.opacity)) return true;
    return /hidden|clip/.test(d.overflow || d['overflow-y'] || '') && ['max-height', 'height', 'max-width', 'width'].some(k => isZero(d[k]));
  }
  const shows = d => (d.display && d.display !== 'none') || d.visibility === 'visible' ||
    ['max-height', 'height', 'opacity'].some(k => d[k] && !isZero(d[k]));
  const fontSize = d => d['font-size'] || (/(?:^|\s)([\d.]+(?:px|pt|em|rem|%))/.exec(d.font || '') || [])[1] || '';

  /**
   * Which parts of the email are hidden, from inline styles and the rules in <style>.
   * box(element) and text(node) return:
   *   ''        shown
   *   'some'    hidden by default, but a media query shows it: phone-only or dark-mode blocks
   *   'hidden'  never shown, like a preheader
   */
  function visibility(doc, linkedCss) {
    const byRule = new Map(), sometimes = new Set(), fonts = new Map();
    const css = [...doc.querySelectorAll('style')].map(s => s.textContent).join('\n') + '\n' + (linkedCss || '');
    const each = (rule, fn) => { try { doc.querySelectorAll(rule.selector).forEach(fn); } catch (e) { /* not a selector this browser knows */ } };
    for (const r of Refs.cssRules(css)) {
      const d = asMap(r.decls), size = fontSize(d);
      if (r.media) { if (r.media !== 'print' && shows(d)) each(r, el => sometimes.add(el)); continue; }
      if (hides(d)) each(r, el => byRule.set(el, r.decls.some(x => x[2])));
      if (size) each(r, el => fonts.set(el, size));
    }
    const boxes = new Map(), sizes = new Map();
    const inline = new Map();
    const styleOf = el => {
      if (!inline.has(el)) inline.set(el, asMap(Refs.declarations(el.getAttribute('style'))));
      return inline.get(el);
    };
    function box(el) {
      if (!el || el.nodeType !== 1 || el.nodeName === 'BODY' || el.nodeName === 'HTML') return '';
      if (boxes.has(el)) return boxes.get(el);
      let v = box(el.parentElement);
      if (v !== 'hidden') {
        const d = styleOf(el);
        const ruled = byRule.has(el) && (byRule.get(el) || !d.display || d.display === 'none');
        if (el.hasAttribute('hidden') || hides(d) || ruled) v = sometimes.has(el) ? 'some' : 'hidden';
      }
      boxes.set(el, v);
      return v;
    }
    // font-size:0 hides text unless something nearer gives it a size again.
    function zeroFont(el) {
      if (!el || el.nodeType !== 1) return false;
      if (sizes.has(el)) return sizes.get(el);
      const own = el.nodeName === 'FONT' && el.hasAttribute('size') ? 'medium' : fontSize(styleOf(el)) || fonts.get(el) || '';
      const relative = !own || /em$|%$|^(?:smaller|larger|inherit)$/.test(own) && !/rem$/.test(own) && !isZero(own);
      const v = relative ? zeroFont(el.parentElement) : isZero(own);
      sizes.set(el, v);
      return v;
    }
    return { box, text: n => box(n.parentElement) || (zeroFont(n.parentElement) ? 'hidden' : '') };
  }

  /* ── DOM helpers ────────────────────────────────────────────────────── */

  const stripInvisible = s => s.replace(new RegExp(INVISIBLE.source, 'g'), '');
  function textOf(el) { return stripInvisible((el.textContent || '').replace(/[\s\u00a0]+/g, ' ')).trim(); }
  function textNodes(root) {
    const out = [];
    const w = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */);
    for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n);
    return out;
  }

  function num(v) {
    if (v == null) return null;
    const m = /^\s*(\d+(?:\.\d+)?)\s*(px)?\s*$/i.exec(String(v));
    return m ? parseFloat(m[1]) : null;
  }
  function styleNum(el, prop) {
    const m = new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*(\\d+(?:\\.\\d+)?)px', 'i').exec(el.getAttribute('style') || '');
    return m ? parseFloat(m[1]) : null;
  }

  // The preview keeps the same elements in the same order, so link 3 in these lists is
  // link 3 there. `any` leaves out what the preview removes or adds.
  const elementsOf = {
    link: doc => [...doc.querySelectorAll('a[href], area[href]')],
    image: doc => [...doc.querySelectorAll('img')],
    bg: doc => [...doc.querySelectorAll('[background], [style]')]
      .filter(el => el.hasAttribute('background') || /url\(/i.test(el.getAttribute('style'))),
    any: doc => (doc.body ? [...doc.body.querySelectorAll('*:not(script):not(style):not(link):not(meta):not(mi-mark)')] : []),
  };

  // What an inbox list shows next to the subject: the first text in the body,
  // including hidden preheaders, until "&zwnj;&nbsp;" filler pushes the rest out.
  function previewText(doc, vis) {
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
        if (!stripInvisible(raw.replace(/[\s\u00a0]/g, ''))) continue;
        started = true;
        hidden = !!vis.text(n);
      }
      for (const ch of raw) {
        if (INVISIBLE.test(ch) || ch === '\u00a0') {
          filler++;
          if (filler >= 6 && text.trim()) break outer;
          // A lone &nbsp; still separates words ("Friday&nbsp;at noon").
          if (ch === '\u00a0' && text && !text.endsWith(' ')) text += ' ';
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

  const VAGUE = new Set(['click here', 'here', 'click', 'more', 'read more', 'learn more', 'link', 'this link', 'this',
    'go', 'details', 'more info', 'info', 'continue', 'view', 'see more', 'find out more', 'click this link', 'tap here', 'download']);

  function findMerge(str, where, out) {
    for (const tag of Refs.tagsIn(str)) if (!out.some(x => x.tag === tag)) out.push({ tag, where });
  }

  function schemeOf(src) {
    const low = src.toLowerCase();
    if (!src) return 'none';
    const m = /^(cid|data|https|http):/.exec(low);
    if (m) return m[1];
    return Refs.isLocalRef(src) ? 'relative' : Refs.isTemplated(src) ? 'template' : 'other';
  }

  function sameAddress(a, b) {
    if (a === b) return true;
    try { return new URL(a).href === new URL(b).href; } catch (e) { return false; }
  }

  /* ── Outlook's own code ─────────────────────────────────────────────── */

  // Links and pictures inside <!--[if mso]>…<![endif]-->. Buttons there usually sit next
  // to the button everyone else sees, so each link is paired with that one (`pair`) and
  // compared: `differs` is 'link', 'text' or ''.
  function outlookParts(doc, links, linkEls) {
    const out = { links: [], images: [] };
    const comments = [];
    const cw = doc.createTreeWalker(doc, 128 /* SHOW_COMMENT */);
    for (let c = cw.nextNode(); c; c = cw.nextNode()) {
      const code = Refs.outlookCode(c.nodeValue);
      if (code) comments.push({ node: c, refs: Refs.outlookRefs(code) });
    }
    if (!comments.length) return out;
    // The nearest link before or after a comment, if no words or other buttons are in between.
    const beside = (node, step) => {
      const w = doc.createTreeWalker(doc.body || doc, 1 | 4 | 128);
      w.currentNode = node;
      for (let n = w[step](); n; n = w[step]()) {
        const link = n.nodeType === 1 ? linkEls.indexOf(n) : n.nodeType === 3 && step === 'previousNode' ? linkEls.indexOf(n.parentNode) : -1;
        if (link >= 0) return link;
        if (n.nodeType === 3 && stripInvisible(n.nodeValue).trim()) return -1;
        if (n.nodeType === 8 && comments.some(c => c.node === n && c.refs.links.length)) return -1;
      }
      return -1;
    };
    const key = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    for (const { node, refs } of comments) {
      refs.images.forEach(x => out.images.push(x));
      for (const l of refs.links) {
        let pair = refs.links.length === 1 ? beside(node, 'nextNode') : -1;
        if (pair < 0 && refs.links.length === 1) pair = beside(node, 'previousNode');
        if (pair < 0 && l.text) pair = links.findIndex(x => key(x.text) === key(l.text));
        const other = links[pair], info = Refs.linkInfo(l.href);
        const differs = !other ? '' : !sameAddress(other.href, l.href) ? 'link'
          : l.text && other.text && key(l.text) !== key(other.text) ? 'text' : '';
        out.links.push(Object.assign({ i: out.links.length, href: l.href, text: l.text, pair, differs }, info));
      }
    }
    return out;
  }

  // Background images: background="" attributes, inline CSS, <style> rules and Outlook's
  // VML. `el` is the element's place in elementsOf.bg, or -1 when there isn't one.
  function backgrounds(doc, linkedCss, outlookImages) {
    const out = [];
    const add = (src, from, el, where) => {
      const s = src.trim();
      if (!s || out.some(b => b.src === s && (b.el === el || el < 0))) return;
      out.push({ i: out.length, src: s, from, el, where: where || '', outlook: false, scheme: schemeOf(s) });
    };
    const urls = decls => {
      const found = [];
      decls.forEach(([k, v]) => { if (/^background(-image)?$/.test(k)) Refs.rewriteCss(v, u => { found.push(u); return null; }); });
      return found;
    };
    elementsOf.bg(doc).forEach((el, k) => {
      if (el.hasAttribute('background')) add(el.getAttribute('background'), 'attribute', k);
      urls(Refs.declarations(el.getAttribute('style'))).forEach(u => add(u, 'style', k));
    });
    const css = [...doc.querySelectorAll('style')].map(s => s.textContent).join('\n') + '\n' + (linkedCss || '');
    for (const r of Refs.cssRules(css)) urls(r.decls).forEach(u => add(u, 'css', -1, r.selector));
    for (const o of outlookImages) {
      const same = out.filter(b => b.src === o.src);
      same.forEach(b => { b.outlook = true; });
      if (!same.length) { add(o.src, 'outlook', -1); out[out.length - 1].outlook = true; }
    }
    return out;
  }

  /* ── Analysis ───────────────────────────────────────────────────────── */

  function analyze(msg) {
    const html = msg.html || '';
    const a = {
      hasHtml: !!html.trim(),
      htmlBytes: utf8Length(html),
      textBytes: utf8Length(msg.text || ''),
      preview: { text: '', hidden: false },
      links: [], images: [], backgrounds: [], merge: [],
      outlook: { links: [], images: [] },
      lang: '', title: '', viewport: false,
      tables: { total: 0, layout: 0, presentation: 0 },
      dark: { media: false, outlook: false, meta: '' },
      hasPlainText: !!(msg.text || '').trim(),
      words: 0, flat: '',
    };
    findMerge(msg.subject, 'subject', a.merge);
    if (!a.hasHtml) {
      const t = (msg.text || '').replace(/\s+/g, ' ').trim();
      a.preview = { text: t.slice(0, 200), hidden: false };
      a.words = t ? t.split(' ').length : 0;
      a.flat = t;
      findMerge(msg.text, 'body', a.merge);
      return a;
    }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const linkedCss = msg.bundle && msg.bundle.css ? msg.bundle.css : ''; // a zip's own stylesheets
    const vis = visibility(doc, linkedCss);
    a.preview = previewText(doc, vis);
    a.lang = (doc.documentElement.getAttribute('lang') || (doc.body && doc.body.getAttribute('lang')) || '').trim();
    a.title = (doc.title || '').trim();
    a.viewport = !!doc.querySelector('meta[name="viewport" i]');
    const csMeta = doc.querySelector('meta[name="color-scheme" i], meta[name="supported-color-schemes" i]');
    const css = html + linkedCss;
    a.dark = {
      media: /prefers-color-scheme\s*:\s*dark/i.test(css),
      outlook: /\[data-ogs[cb]\]/i.test(css),
      meta: csMeta ? (csMeta.getAttribute('content') || '') : '',
    };

    const linkEls = elementsOf.link(doc);
    const linkIndex = new Map(linkEls.map((el, i) => [el, i]));
    a.links = linkEls.map((el, i) => {
      const href = (el.getAttribute('href') || '').trim();
      const img = el.querySelector('img');
      const text = textOf(el);
      const imgAlt = img ? (img.getAttribute('alt') || '').trim() : '';
      const info = Refs.linkInfo(href);
      if (info.kind === 'anchor') {
        let id = href.slice(1);
        try { id = decodeURIComponent(id); } catch (e) { /* keep */ }
        if (id !== 'top' && !doc.getElementById(id) && !doc.getElementsByName(id).length) {
          info.kind = 'broken';
          info.problem = { code: 'anchor', why: 'points to a spot that isn’t in this email' };
        }
      }
      let decoded = href;
      try { decoded = decodeURI(href); } catch (e) { /* keep */ }
      const merge = [];
      findMerge(decoded, 'link', merge);
      merge.forEach(m => { if (!a.merge.some(x => x.tag === m.tag)) a.merge.push(m); });
      const vague = VAGUE.has(text.toLowerCase().replace(/[.!?:»›>→\s]+$/g, '').trim());
      const words = textNodes(el).filter(n => stripInvisible(n.nodeValue).trim());
      const hidden = vis.box(el) || (!img && words.length && words.every(n => vis.text(n)) ? vis.text(words[0]) : '');
      return Object.assign({
        i, href, text, imgAlt, hasImage: !!img, vague,
        noName: !(text || imgAlt) && !(el.getAttribute('aria-label') || el.getAttribute('title')),
        merge: merge.length > 0 || info.kind === 'template',
        hidden,
        unsubscribe: /unsubscribe|opt[\s-]?out|manage (your )?(email )?preferences/i.test(text + ' ' + href),
      }, info);
    });

    a.images = elementsOf.image(doc).map((el, i) => {
      const src = (el.getAttribute('src') || '').trim();
      const alt = el.hasAttribute('alt') ? el.getAttribute('alt') : null;
      const w = num(el.getAttribute('width')), h = num(el.getAttribute('height'));
      const sw = styleNum(el, 'width'), sh = styleNum(el, 'height');
      const width = w != null ? w : sw, height = h != null ? h : sh;
      const link = el.closest('a[href]');
      findMerge(src, 'image', a.merge);
      return {
        i, src, alt, width, height, widthAttr: w != null, scheme: schemeOf(src),
        pixel: (width != null && width <= 3 && height != null && height <= 3),
        hidden: vis.box(el),
        link: link && linkIndex.has(link) ? linkIndex.get(link) : -1,
      };
    });

    a.outlook = outlookParts(doc, a.links, linkEls);
    a.backgrounds = backgrounds(doc, linkedCss, a.outlook.images.filter(o => !a.images.some(i => i.src === o.src)));
    a.backgrounds.forEach(b => findMerge(b.src, 'image', a.merge));

    const tables = [...doc.querySelectorAll('table')];
    a.tables.total = tables.length;
    for (const t of tables) {
      if (t.querySelector('th, caption')) continue;
      a.tables.layout++;
      if (/^(presentation|none)$/i.test(t.getAttribute('role') || '')) a.tables.presentation++;
    }

    const flat = !doc.body ? '' : textNodes(doc.body).filter(n => !SKIP_TEXT.has(n.parentNode.nodeName))
      .map(n => n.nodeValue).join(' ').replace(/[\s\u00a0]+/g, ' ').trim();
    a.words = flat ? flat.split(' ').length : 0;
    a.flat = flat;
    findMerge(flat, 'body', a.merge);
    // Eloqua writes its fields as <span class="eloquaemail">First_Name1</span>.
    doc.querySelectorAll('.eloquaemail').forEach(el => {
      const tag = textOf(el);
      if (tag && !a.merge.some(x => x.tag === tag)) a.merge.push({ tag, where: 'Eloqua field' });
    });
    return a;
  }

  /* ── Checks ─────────────────────────────────────────────────────────── */

  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const quote = s => `“${s}”`;
  const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const listOf = (items, n = 4) => {
    const shown = items.slice(0, n).map(quote);
    if (items.length > n) shown.push(`${items.length - n} more`);
    return shown.length > 1 ? shown.slice(0, -1).join(', ') + ' and ' + shown[shown.length - 1] : shown[0] || '';
  };

  /**
   * a: analyze() result, msg: parsed message, hi: headerInfo(), rt: what the rendered preview
   * measured: { ready, imagesOn, images: [{ broken, natural, shown }], backgrounds: [{ broken }] }.
   * Each check has an id that stays the same between emails, and refs like ['link:2', 'bg:0'].
   */
  function buildChecks(a, msg, hi, rt) {
    const C = [];
    const add = (id, cat, level, title, detail, refs) =>
      C.push({ id, cat, level, title, detail: detail || '', refs: refs && refs.length ? [...new Set(refs)] : null });
    const at = (type, list) => list.map(x => `${type}:${x.i}`);
    const bgAt = list => list.filter(b => b.el >= 0).map(b => 'bg:' + b.el);
    const isMail = msg.kind !== 'html';

    // Deliverability
    if (a.hasHtml) {
      const size = fmtSize(a.htmlBytes);
      if (a.htmlBytes >= GMAIL_CLIP) add('size', 'Deliverability', 'error', 'Gmail will clip this email', `The HTML is ${size}. Gmail cuts messages off after 102 KB and hides the rest behind a “View entire message” link, which can include your footer and unsubscribe link.`);
      else if (a.htmlBytes >= 90 * 1024) add('size', 'Deliverability', 'warn', 'Close to Gmail’s clipping limit', `The HTML is ${size}. Gmail clips at 102 KB, and personalization or link tracking can push it over.`);
      else add('size', 'Deliverability', 'pass', `HTML size ${size}`, 'Under Gmail’s 102 KB clipping limit.');
    }
    const unsubLink = a.links.find(l => l.unsubscribe);
    if (unsubLink || hi.listUnsubscribe) {
      const bits = [];
      if (unsubLink) bits.push(`Link: ${quote(unsubLink.text || unsubLink.href)}.`);
      if (hi.listUnsubscribe) bits.push(`List-Unsubscribe header present${hi.listUnsubscribePost ? ' with one-click support' : ', but no List-Unsubscribe-Post (one-click) header'}.`);
      add('unsubscribe', 'Deliverability', 'pass', 'Unsubscribe option found', bits.join(' '), unsubLink ? at('link', [unsubLink]) : null);
    } else if (a.hasHtml || isMail) {
      add('unsubscribe', 'Deliverability', 'info', 'No unsubscribe link found', 'Bulk and marketing email needs a visible unsubscribe link, and Gmail and Yahoo require a one-click List-Unsubscribe header from bulk senders. Ignore this for one-to-one messages.');
    }
    if (msg.kind === 'eml' && a.hasHtml) {
      if (a.hasPlainText) add('plain-text', 'Deliverability', 'pass', 'Has a plain-text version', fmtSize(a.textBytes) + ' text/plain part.');
      else add('plain-text', 'Deliverability', 'info', 'No plain-text version', 'Some clients, screen readers and spam filters use the text/plain part. Most email platforms can generate one for you.');
    }
    const auth = hi.auth || {};
    const mechs = ['spf', 'dkim', 'dmarc'].filter(k => auth[k]);
    if (mechs.length) {
      const bad = mechs.filter(k => auth[k].result !== 'pass');
      if (bad.length) add('auth', 'Deliverability', 'warn', `Authentication: ${bad.map(k => `${k.toUpperCase()} ${auth[k].result}`).join(', ')}`, 'The receiving server recorded this in Authentication-Results. Failing checks make spam filtering or rejection more likely. See the Headers tab for details.');
      else add('auth', 'Deliverability', 'pass', `${mechs.map(k => k.toUpperCase()).join(', ')} passed`, 'From the receiving server’s Authentication-Results header.');
    }

    // Content
    if (!msg.subject || !msg.subject.trim()) add('subject', 'Content', 'warn', 'No subject line');
    else if ([...msg.subject].length > 70) add('subject', 'Content', 'info', `Long subject (${[...msg.subject].length} characters)`, 'Phones usually show 35–45 characters of a subject. Put the important words first.');
    else add('subject', 'Content', 'pass', `Subject length OK (${[...msg.subject].length} characters)`);
    if (a.merge.length) {
      const found = `Found ${a.merge.slice(0, 4).map(m => `${short(m.tag, 60)} (${m.where})`).join(', ')}${a.merge.length > 4 ? ` and ${a.merge.length - 4} more` : ''}.`;
      const refs = at('link', a.links.filter(l => l.merge));
      if (isMail) add('merge', 'Content', 'warn', `Unfilled merge ${a.merge.length === 1 ? 'tag' : 'tags'}`, `${found} Personalization didn’t run, or this is a template.`, refs);
      else add('merge', 'Content', 'info', `${plural(a.merge.length, 'template tag')} to fill in`, `${found} Your email platform should replace ${a.merge.length === 1 ? 'it' : 'them'} when it sends. Check that the names match its fields.`, refs);
    } else add('merge', 'Content', 'pass', 'No unfilled merge tags');
    if (a.hasHtml) {
      if (a.preview.text) add('preview-text', 'Content', 'pass', a.preview.hidden ? 'Has hidden preheader text' : 'Preview text comes from the body', quote(short(a.preview.text, 111)) + (a.preview.hidden ? '' : ' A hidden preheader lets you choose what the inbox shows.'));
      else add('preview-text', 'Content', 'info', 'No preview text', 'Inbox lists show the first text in the email next to the subject. Add a short hidden preheader.');

      const broken = a.links.filter(l => l.problem);
      const brokenMso = a.outlook.links.filter(l => l.problem && !broken.some(b => b.href === l.href));
      const allBroken = broken.concat(brokenMso);
      if (allBroken.length) {
        const why = [...new Map(allBroken.map(l => [l.href, l])).values()];
        add('broken-links', 'Content', 'error', `${plural(allBroken.length, 'link')} won’t work`,
          why.slice(0, 3).map(l => `${quote(short(l.href || 'mailto:', 60))} ${l.problem.why}.`).join(' ') + (why.length > 3 ? ` ${why.length - 3} more in the Links tab.` : ''),
          at('link', broken).concat(brokenMso.filter(l => l.pair >= 0).map(l => 'link:' + l.pair)));
      }
      const empty = a.links.filter(l => l.kind === 'empty' || l.kind === 'script');
      if (empty.length) add('empty-links', 'Content', 'warn', `${plural(empty.length, 'link goes', 'links go')} nowhere`, 'Links with an empty href, “#” or javascript: don’t work in email clients.', at('link', empty));
      const differs = a.outlook.links.filter(l => l.differs);
      if (differs.length) {
        const d = differs.find(l => l.differs === 'link') || differs[0], other = a.links[d.pair];
        const n = differs.filter(l => l.differs === d.differs).length;
        const name = quote(short(d.text || other.text || other.imgAlt || 'This button', 50));
        add('outlook-links', 'Content', 'warn',
          d.differs === 'link' ? `${plural(n, 'button goes', 'buttons go')} somewhere else in Outlook` : `${plural(n, 'button says', 'buttons say')} something else in Outlook`,
          `Outlook for Windows uses its own copy of the button. ` + (d.differs === 'link'
            ? `${name} goes to ${short(d.href || 'nowhere', 80)} there, and to ${short(other.href || 'nowhere', 80)} everywhere else.`
            : `It says ${quote(short(d.text, 50))} there, and ${quote(short(other.text, 50))} everywhere else.`),
          differs.map(l => 'link:' + l.pair));
      }
      const httpImgs = a.images.filter(i => i.scheme === 'http'), httpBgs = a.backgrounds.filter(b => b.scheme === 'http');
      if (httpImgs.length + httpBgs.length) add('http-images', 'Content', 'warn', `${plural(httpImgs.length + httpBgs.length, 'image uses', 'images use')} http://`, 'Some clients block or flag images that aren’t served over https.', at('image', httpImgs).concat(bgAt(httpBgs)));
      const httpLinks = a.links.filter(l => l.kind === 'http');
      if (httpLinks.length) add('http-links', 'Content', 'info', `${plural(httpLinks.length, 'link uses', 'links use')} http://`, 'Browsers may show a “not secure” warning. Use https where the site supports it.', at('link', httpLinks));
      // Files next to the HTML: a zip with index.html and its assets, or relative paths without them.
      const relImgs = a.images.filter(i => i.scheme === 'relative'), relBgs = a.backgrounds.filter(b => b.scheme === 'relative');
      const relRefs = at('image', relImgs).concat(bgAt(relBgs)), relCount = relImgs.length + relBgs.length;
      const b = msg.bundle;
      const missingRefs = new Set(b ? b.missing.map(m => m.ref) : []);
      // Images that other checks already explain aren't reported again as "didn't load".
      const explained = i => i.scheme === 'template' || (b ? missingRefs.has(i.src) : i.scheme === 'relative');
      const covered = a.images.concat(a.backgrounds).some(explained);
      if (b) {
        if (b.missing.length) {
          add('missing-files', 'Content', 'error', `${plural(b.missing.length, 'file is', 'files are')} missing from the zip`,
            `The HTML points to ${listOf(b.missing.map(m => m.ref))}, but ${b.missing.length === 1 ? 'it isn’t' : 'they aren’t'} in the zip. Check the spelling and the folder.`,
            at('image', a.images.filter(i => missingRefs.has(i.src))).concat(bgAt(a.backgrounds.filter(i => missingRefs.has(i.src)))));
        } else if (b.used.length) {
          add('missing-files', 'Content', 'pass', 'Every file the HTML uses is in the zip', `${plural(b.used.length, 'file')} found.`);
        }
        if (b.caseMismatch.length) {
          add('file-case', 'Content', 'warn', 'File names differ in upper and lower case',
            b.caseMismatch.slice(0, 3).map(m => `${quote(m.ref)} is ${quote(m.actual)} in the zip`).join('; ') +
            '. That works on Windows and Mac, but web servers and most email platforms treat them as different files, so these break once they’re uploaded.');
        }
        if (relCount) {
          add('relative-images', 'Content', 'info', `${plural(relCount, 'image uses a relative path', 'images use relative paths')}`,
            'They load from the zip here. Before sending, the images have to be hosted and these paths replaced with full https:// URLs. Some email platforms do this when you import a zip.', relRefs);
        }
        if (b.unused.length) {
          add('unused-files', 'Content', 'info', `${plural(b.unused.length, 'file in the zip isn’t', 'files in the zip aren’t')} used`,
            `Nothing in the HTML points to ${listOf(b.unused)}.`);
        }
      } else if (relCount) {
        add('relative-images', 'Content', 'warn', `${plural(relCount, 'image uses a relative path', 'images use relative paths')}`,
          `Paths like ${quote((relImgs[0] || relBgs[0]).src)} only work next to their files, so these images won’t show in an email. To preview them, open the zip or folder that has the HTML and its assets.`, relRefs);
      }
      if (rt && rt.ready && rt.imagesOn) {
        const failed = (list, seen) => list.filter(i => seen && seen[i.i] && seen[i.i].broken && !explained(i));
        const imgs = failed(a.images, rt.images), bgs = failed(a.backgrounds, rt.backgrounds);
        if (imgs.length + bgs.length) add('broken-images', 'Content', 'error', `${plural(imgs.length + bgs.length, 'image', 'images')} didn’t load`, 'Recipients will see an empty box or alt text. Check that the URLs are public and spelled right.', at('image', imgs).concat(bgAt(bgs)));
        else if (a.images.length + a.backgrounds.length && !covered) add('broken-images', 'Content', 'pass', 'All images loaded');
      }
    }

    // Accessibility
    if (a.hasHtml) {
      const content = a.images.filter(i => !i.pixel && i.hidden !== 'hidden');
      const noAlt = content.filter(i => i.alt === null);
      if (noAlt.length) add('alt-text', 'Accessibility', 'warn', `${plural(noAlt.length, 'image has', 'images have')} no alt text`, 'Screen readers may read out the file name instead, and the image is blank when images are blocked. Use alt="" for decorative images.', at('image', noAlt));
      else if (content.length) add('alt-text', 'Accessibility', 'pass', 'Every image has alt text');
      const nameless = a.links.filter(l => l.noName && l.hidden !== 'hidden' && l.kind !== 'empty');
      if (nameless.length) add('link-names', 'Accessibility', 'warn', `${plural(nameless.length, 'link has', 'links have')} no text`, 'Screen readers can only read out the web address. If the link is an image, describe where it goes in the alt text.', at('link', nameless));
      const vague = a.links.filter(l => l.vague);
      if (vague.length) add('vague-links', 'Accessibility', 'info', `Vague link text: ${[...new Set(vague.map(l => quote(l.text)))].slice(0, 3).join(', ')}`, 'Screen-reader users often jump from link to link. Say where the link goes, like “Register for the workshop”.', at('link', vague));
      if (!a.lang) add('lang', 'Accessibility', 'info', 'No language set', 'Add lang="en" (or the right language) to the <html> tag so screen readers pronounce the text correctly.');
      else add('lang', 'Accessibility', 'pass', `Language set (${a.lang})`);
      const missing = a.tables.layout - a.tables.presentation;
      if (missing > 0) add('table-roles', 'Accessibility', 'info', `${missing} of ${plural(a.tables.layout, 'layout table')} lack role="presentation"`, 'Without it, some screen readers announce the rows and columns of layout tables.');
      else if (a.tables.layout) add('table-roles', 'Accessibility', 'pass', 'Layout tables use role="presentation"');
    }

    // Rendering
    if (a.hasHtml) {
      if (!a.viewport) add('viewport', 'Rendering', 'info', 'No viewport meta tag', 'Without <meta name="viewport" content="width=device-width">, some phone apps show the email zoomed out.');
      else add('viewport', 'Rendering', 'pass', 'Has a viewport meta tag');
      const noWidth = a.images.filter(i => !i.widthAttr && !i.pixel && i.scheme !== 'none');
      if (noWidth.length) add('image-width', 'Rendering', 'info', `${plural(noWidth.length, 'image has', 'images have')} no width attribute`, 'Outlook for Windows ignores CSS widths on images and shows them at full size. Set the width attribute too.', at('image', noWidth));
      const { media, outlook, meta } = a.dark;
      if (media) add('dark', 'Rendering', 'pass', 'Has dark-mode styles', `Uses prefers-color-scheme${outlook ? ', plus [data-ogsc] for Outlook’s apps' : ''}${meta ? `, and declares color-scheme: ${meta}` : ''}. Compare the Dark and Inverted previews.`);
      else if (outlook) add('dark', 'Rendering', 'info', 'Dark-mode styles only for Outlook’s apps', 'It has [data-ogsc] rules, which only Outlook’s website and phone apps read. Apple Mail needs prefers-color-scheme, so the Dark preview here looks the same as Light.');
      else add('dark', 'Rendering', 'info', 'No dark-mode styles', 'Outlook and the Gmail apps may invert the colors on their own. Check the Inverted preview for unreadable text or logos.');
      if (rt && rt.ready && rt.imagesOn) {
        const up = a.images.filter(i => { const r = rt.images[i.i]; return r && !r.broken && r.natural && r.shown && r.shown.w > r.natural.w * 1.05 && !i.pixel; });
        if (up.length) add('upscaled', 'Rendering', 'info', `${plural(up.length, 'image is', 'images are')} shown larger than actual size`, 'These look blurry, especially on high-density screens. Export images at twice their display size.', at('image', up));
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
   * opts: { scheme: 'light'|'dark'|'invert', images: boolean, resolve(url) → blob URL | null,
   *         stylesheet(path) → CSS from the zip | null, darkStyles, colorSchemeMeta,
   *         edit(doc), called last, to change what's shown }
   * Returns HTML for iframe.srcdoc: scripts and handlers removed, javascript: links
   * neutralised, cid: images resolved, color-scheme forced, CSP added.
   */
  function renderDoc(html, opts) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const dark = opts.scheme === 'dark';
    doc.querySelectorAll('script, meta[http-equiv]').forEach(el => {
      if (el.localName === 'script' || /refresh|content-security-policy|set-cookie/i.test(el.getAttribute('http-equiv') || '')) el.remove();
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
    // A stylesheet from the zip goes in place of its @import. One that isn't there is dropped.
    const fixCss = css => Refs.rewriteCss(css, swap, (ref, media) => {
      if (!local(ref)) return null;
      const text = opts.stylesheet ? opts.stylesheet(ref) : null;
      return text == null ? '' : media ? `@media ${media}{${text}}` : text;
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
    doc.querySelectorAll('image, use').forEach(el => { // inside an inline <svg>
      for (const name of ['href', 'xlink:href']) {
        const u = swap(el.getAttribute(name) || '');
        if (u) el.setAttribute(name, u);
      }
    });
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
    if (opts.edit) opts.edit(doc);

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
  function htmlToText(html, linkedCss) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const vis = visibility(doc, linkedCss);
    let out = '';
    (function rec(node) {
      for (const c of node.childNodes) {
        if (c.nodeType === 3) { out += vis.text(c) ? ' ' : c.nodeValue.replace(/[\s\u00a0]+/g, ' '); continue; }
        if (c.nodeType !== 1) continue;
        const tag = c.nodeName;
        if (SKIP_TEXT.has(tag) || vis.box(c)) continue;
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
    return stripInvisible(out).split('\n')
      .map(l => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  return {
    analyze, buildChecks, summarize, headerInfo, renderDoc, highlightHtml, htmlToText, textToHtml,
    visibility, elementsOf, stripInvisible, SKIP_TEXT, fmtSize, escHtml, utf8Length, GMAIL_CLIP,
  };
});
