/*
 * Mail Inspector — MIME / RFC 5322 parser.
 *
 * The message is handled as a "binary string" (one JS char per byte) so that
 * every part can be decoded with its *own* declared charset. Decoding the whole
 * file as UTF-8 up front (what v1 did) mangles 8-bit parts and Q-encoded words.
 *
 * Works in the browser (window.Mime) and in Node for the tests (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Mime = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ── Bytes ⇄ binary strings ─────────────────────────────────────────── */

  function toU8(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    throw new TypeError('Expected bytes');
  }

  function bytesToBin(u8) {
    let out = '';
    for (let i = 0; i < u8.length; i += 0x8000) {
      out += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    }
    return out;
  }

  function binToBytes(s) {
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i) & 0xff;
    return u8;
  }

  /* ── Charsets ───────────────────────────────────────────────────────── */

  // Labels TextDecoder doesn't know but mail software emits.
  const EXTRA_LABELS = {
    cp932: 'shift_jis', 'ms-932': 'shift_jis', cp936: 'gbk', 'ms-936': 'gbk',
    cp949: 'euc-kr', 'ks_c_5601': 'euc-kr', cp950: 'big5', 'big5-hkscs': 'big5',
    'x-mac-roman': 'macintosh', 'mac-roman': 'macintosh', 'iso-8859-8-e': 'iso-8859-8',
    'x-unicode20utf8': 'utf-8', 'unicode-2-0-utf-8': 'utf-8', 'utf8mb4': 'utf-8',
  };

  const decoders = new Map();
  function decoderFor(label) {
    let key = String(label || '').trim().toLowerCase().replace(/^["']+|["']+$/g, '');
    if (!key) return null;
    key = EXTRA_LABELS[key] || key;
    if (decoders.has(key)) return decoders.get(key);
    let d = null;
    try { d = new TextDecoder(key); } catch (e) { d = null; }
    decoders.set(key, d);
    return d;
  }

  const utf8 = new TextDecoder('utf-8');
  const utf8Strict = new TextDecoder('utf-8', { fatal: true });
  const win1252 = new TextDecoder('windows-1252');

  function hasHighBytes(u8) {
    for (let i = 0; i < u8.length; i++) if (u8[i] > 0x7f) return true;
    return false;
  }

  function guessText(u8) {
    if (!hasHighBytes(u8)) return utf8.decode(u8);
    try { return utf8Strict.decode(u8); } catch (e) { return win1252.decode(u8); }
  }

  /**
   * Decode bytes using a declared charset. A missing or US-ASCII label is
   * treated as a hint only: real mail often sends UTF-8 under those labels.
   */
  function decodeText(u8, charset) {
    const cs = String(charset || '').trim().toLowerCase();
    if (!cs || /^(us-?ascii|ascii|ansi_x3\.4-1968|iso646-us|us)$/.test(cs)) return guessText(u8);
    const d = decoderFor(cs);
    return d ? d.decode(u8) : guessText(u8);
  }

  // Strings from Outlook and headers can be raw bytes *or* already-decoded text.
  function toText(s) {
    s = String(s == null ? '' : s);
    if (!/[\x80-\xff]/.test(s) || /[^\x00-\xff]/.test(s)) return s;
    return guessText(binToBytes(s));
  }

  /* ── Transfer encodings ─────────────────────────────────────────────── */

  function b64ToBin(str) {
    let s = String(str).replace(/[^A-Za-z0-9+/]/g, '');
    const rem = s.length % 4;
    if (rem === 1) s = s.slice(0, -1);
    else if (rem) s += '='.repeat(4 - rem);
    try { return atob(s); } catch (e) { return ''; }
  }

  function qpToBin(s) {
    return String(s)
      .replace(/[\t ]+(?=\r?\n)/g, '')        // transport padding
      .replace(/=\r?\n/g, '')                 // soft line breaks
      .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }

  /* ── Header values (RFC 2047 encoded-words, RFC 6532 UTF-8) ─────────── */

  const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;

  function decodeWords(str) {
    str = String(str == null ? '' : str);
    if (str.indexOf('=?') < 0) return str;
    let out = '', last = 0, run = null, m;
    const flush = () => {
      if (run) { out += decodeText(binToBytes(run.bin), run.cs); run = null; }
    };
    ENCODED_WORD.lastIndex = 0;
    while ((m = ENCODED_WORD.exec(str))) {
      const gap = str.slice(last, m.index);
      // Whitespace between two encoded-words is not part of the text.
      if (!(run && /^\s*$/.test(gap))) { flush(); out += gap; }
      const cs = m[1].split('*')[0];
      const bin = /b/i.test(m[2])
        ? b64ToBin(m[3])
        : m[3].replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      // Concatenate bytes of adjacent same-charset words before decoding, so a
      // multi-byte character split across two words survives.
      if (run && run.cs.toLowerCase() === cs.toLowerCase()) run.bin += bin;
      else { flush(); run = { cs, bin }; }
      last = ENCODED_WORD.lastIndex;
    }
    flush();
    return out + str.slice(last);
  }

  function decodeHeader(raw) {
    return decodeWords(toText(raw)).replace(/[\r\n]+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  }

  /* ── Header blocks ──────────────────────────────────────────────────── */

  function parseHeaders(bin) {
    const list = [];
    for (const line of String(bin).split(/\r\n|\n|\r/)) {
      if (!line) continue;
      if ((line[0] === ' ' || line[0] === '\t') && list.length) {
        list[list.length - 1].raw += ' ' + line.replace(/^[ \t]+/, '');
        continue;
      }
      const i = line.indexOf(':');
      if (i <= 0) continue; // e.g. an mbox "From " separator line
      const name = line.slice(0, i).trim();
      if (!/^[\x21-\x39\x3b-\x7e]+$/.test(name)) continue;
      list.push({ name, raw: line.slice(i + 1).replace(/^[ \t]+/, '') });
    }
    return list;
  }

  function headerRaw(headers, name) {
    name = name.toLowerCase();
    for (const h of headers) if (h.name.toLowerCase() === name) return h.raw;
    return '';
  }

  /* ── Structured values: Content-Type / Content-Disposition params ────── */

  function splitTopLevel(s, sep) {
    const out = [];
    let cur = '', q = false, angle = 0, paren = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        cur += c;
        if (c === '\\' && i + 1 < s.length) cur += s[++i];
        else if (c === '"') q = false;
        continue;
      }
      if (c === '"') q = true;
      else if (c === '<') angle++;
      else if (c === '>' && angle) angle--;
      else if (c === '(') paren++;
      else if (c === ')' && paren) paren--;
      else if (c === sep && !angle && !paren) { out.push(cur); cur = ''; continue; }
      cur += c;
    }
    out.push(cur);
    return out;
  }

  function unquote(s) {
    s = s.trim();
    if (s[0] !== '"') return s;
    let out = '';
    for (let i = 1; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && i + 1 < s.length) { out += s[++i]; continue; }
      if (c === '"') break;
      out += c;
    }
    return out;
  }

  function parseStructured(raw) {
    const res = { value: '', params: {} };
    if (!raw) return res;
    const parts = splitTopLevel(String(raw), ';');
    res.value = (parts.shift() || '').replace(/\([^)]*\)/g, '').trim().toLowerCase();
    const extended = {};
    for (const p of parts) {
      const eq = p.indexOf('=');
      if (eq < 0) continue;
      const name = p.slice(0, eq).trim().toLowerCase();
      const val = unquote(p.slice(eq + 1));
      const m = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(name);
      if (!m) continue;
      if (m[2] !== undefined || m[3]) {
        (extended[m[1]] = extended[m[1]] || []).push({ idx: m[2] ? +m[2] : 0, enc: !!m[3], val });
      } else if (!(m[1] in res.params)) {
        res.params[m[1]] = val;
      }
    }
    // RFC 2231: name*0*=utf-8''%E2%82%AC; name*1=...
    for (const name of Object.keys(extended)) {
      const segs = extended[name].sort((a, b) => a.idx - b.idx);
      let charset = '', bin = '';
      segs.forEach((seg, i) => {
        let v = seg.val;
        if (seg.enc) {
          if (i === 0) {
            const q = /^([^']*)'[^']*'([\s\S]*)$/.exec(v);
            if (q) { charset = q[1]; v = q[2]; }
          }
          v = v.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        }
        bin += v;
      });
      res.params[name] = decodeText(binToBytes(bin), charset);
    }
    // Non-standard but common: RFC 2047 words or raw UTF-8 inside quoted filenames.
    for (const k of ['name', 'filename']) {
      if (k in res.params && !extended[k]) res.params[k] = decodeHeader(res.params[k]);
    }
    return res;
  }

  /* ── Addresses ──────────────────────────────────────────────────────── */

  function parseAddresses(raw) {
    if (!raw) return [];
    const s = toText(raw);
    const out = [];
    for (let tok of splitTopLevel(s, ',')) {
      tok = tok.trim();
      if (!tok) continue;
      // Group syntax — "Team: a@x, b@y;" — keep the members, drop the label.
      const g = /^([^"<>@,]*?):\s*([\s\S]*?);?\s*$/.exec(tok);
      if (g && !/^mailto$/i.test(g[1].trim())) {
        tok = g[2].trim();
        if (!tok) { out.push({ name: decodeWords(g[1].trim()), address: '' }); continue; }
      }
      tok = tok.replace(/;\s*$/, '');
      let name = '', address = '';
      const lt = tok.lastIndexOf('<'), gt = tok.lastIndexOf('>');
      if (lt >= 0 && gt > lt) {
        address = tok.slice(lt + 1, gt).trim();
        name = tok.slice(0, lt).trim();
      } else {
        const cm = /\(([^)]*)\)/.exec(tok);
        address = tok.replace(/\([^)]*\)/g, '').trim();
        if (cm) name = cm[1].trim();
      }
      if (name[0] === '"') name = unquote(name);
      name = decodeWords(name).replace(/\s+/g, ' ').trim();
      address = address.replace(/^mailto:/i, '').trim();
      if (name === address) name = '';
      if (name || address) out.push({ name, address });
    }
    return out;
  }

  function formatAddress(a) {
    if (!a) return '';
    if (a.name && a.address) return `${a.name} <${a.address}>`;
    return a.name || a.address || '';
  }

  /* ── Dates ──────────────────────────────────────────────────────────── */

  function parseDate(raw) {
    if (!raw) return '';
    const s = String(raw).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
    let d = new Date(s);
    if (isNaN(d)) d = new Date(s.replace(/^[A-Za-z]{2,},?\s*/, ''));
    if (isNaN(d)) d = new Date(s.replace(/\s+[A-Z]{2,5}$/, ''));
    return isNaN(d) ? '' : d.toISOString();
  }

  /* ── MIME tree ──────────────────────────────────────────────────────── */

  function splitEntity(bin) {
    if (/^\r?\n/.test(bin)) return { head: '', body: bin.replace(/^\r?\n/, '') };
    const m = /\r?\n\r?\n/.exec(bin);
    if (!m) return { head: bin, body: '' };
    return { head: bin.slice(0, m.index), body: bin.slice(m.index + m[0].length) };
  }

  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function splitMultipart(body, boundary) {
    const parts = [];
    const re = new RegExp('(?:^|\\r?\\n)--' + escapeRe(boundary) + '(--)?[ \\t]*(?=\\r?\\n|$)', 'g');
    let m, start = -1;
    while ((m = re.exec(body))) {
      if (start >= 0) parts.push(body.slice(start, m.index));
      if (m[1]) { start = -1; break; }
      let s = re.lastIndex;
      if (body[s] === '\r') s++;
      if (body[s] === '\n') s++;
      start = s;
      if (m[0] === '') re.lastIndex++;
    }
    if (start >= 0) parts.push(body.slice(start)); // no closing delimiter
    return parts;
  }

  function parseEntity(bin, depth) {
    const { head, body } = splitEntity(bin);
    const headers = parseHeaders(head);
    const ct = parseStructured(headerRaw(headers, 'content-type'));
    const cd = parseStructured(headerRaw(headers, 'content-disposition'));
    const node = {
      headers,
      type: ct.value && ct.value.indexOf('/') > 0 ? ct.value : 'text/plain',
      params: ct.params,
      encoding: headerRaw(headers, 'content-transfer-encoding').trim().toLowerCase(),
      disposition: cd.value,
      dparams: cd.params,
      cid: headerRaw(headers, 'content-id').trim().replace(/^<|>$/g, '').trim(),
      location: headerRaw(headers, 'content-location').trim(),
      body,
      children: null,
    };
    if (node.type.startsWith('multipart/')) {
      const b = ct.params.boundary;
      if (b && depth < 40) {
        const kids = splitMultipart(body, b).filter(p => p.trim() !== '');
        if (kids.length) node.children = kids.map(p => parseEntity(p, depth + 1));
      }
      if (!node.children) node.type = 'text/plain'; // malformed: show the raw body
    }
    return node;
  }

  function leafBytes(node) {
    if (node.encoding === 'base64') return binToBytes(b64ToBin(node.body));
    if (node.encoding === 'quoted-printable') return binToBytes(qpToBin(node.body));
    return binToBytes(node.body);
  }

  const EXT = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
    'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'application/pdf': 'pdf', 'text/plain': 'txt',
    'text/html': 'html', 'text/calendar': 'ics', 'text/css': 'css', 'message/rfc822': 'eml',
    'application/zip': 'zip', 'text/csv': 'csv', 'application/json': 'json',
  };
  const MIME_BY_EXT = Object.fromEntries(Object.entries(EXT).map(([k, v]) => [v, k]));
  MIME_BY_EXT.jpeg = MIME_BY_EXT.jpg = 'image/jpeg';
  Object.assign(MIME_BY_EXT, {
    avif: 'image/avif', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
    mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', js: 'text/javascript', xml: 'application/xml', md: 'text/markdown',
  });
  MIME_BY_EXT.htm = 'text/html';
  MIME_BY_EXT.msg = 'application/vnd.ms-outlook';
  MIME_BY_EXT.docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  MIME_BY_EXT.xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  MIME_BY_EXT.pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

  function mimeFromName(name) {
    const m = /\.([a-z0-9]+)$/i.exec(name || '');
    return (m && MIME_BY_EXT[m[1].toLowerCase()]) || 'application/octet-stream';
  }

  function quickSubject(u8) {
    const { head } = splitEntity(bytesToBin(u8.subarray(0, 64 * 1024)));
    return decodeHeader(headerRaw(parseHeaders(head), 'subject'));
  }

  function makeAttachment(node) {
    const data = leafBytes(node);
    const isMessage = node.type === 'message/rfc822' || node.type === 'message/global';
    let name = node.dparams.filename || node.params.name || '';
    if (!name && isMessage) {
      const subj = quickSubject(data).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
      name = (subj || 'Attached message') + '.eml';
    }
    return {
      name,
      mime: node.type,
      size: data.length,
      data,
      contentId: node.cid,
      contentLocation: node.location,
      inline: node.disposition === 'inline' || (!!node.cid && node.disposition !== 'attachment'),
      isMessage,
    };
  }

  function isBodyText(node) {
    if (node.disposition === 'attachment') return false;
    if (node.dparams.filename || node.params.name) return false;
    return node.type === 'text/html' || node.type === 'text/plain';
  }

  // Walk the tree the way mail clients do and pick the bodies.
  function collect(node) {
    const r = { html: [], text: [], atts: [] };
    const kids = node.children;
    if (kids) {
      if (node.type === 'multipart/alternative') {
        const subs = kids.map(collect);
        for (let i = subs.length - 1; i >= 0; i--) if (subs[i].html.length) { r.html = subs[i].html; break; }
        for (let i = subs.length - 1; i >= 0; i--) if (subs[i].text.length) { r.text = subs[i].text; break; }
        subs.forEach(s => r.atts.push(...s.atts));
      } else if (node.type === 'multipart/related') {
        let rootIdx = 0;
        const start = String(node.params.start || '').replace(/^<|>$/g, '');
        if (start) { const i = kids.findIndex(k => k.cid === start); if (i >= 0) rootIdx = i; }
        const main = collect(kids[rootIdx]);
        r.html = main.html; r.text = main.text; r.atts.push(...main.atts);
        kids.forEach((k, i) => {
          if (i === rootIdx) return;
          if (k.children) r.atts.push(...collect(k).atts);
          else r.atts.push(Object.assign(makeAttachment(k), { inline: true }));
        });
      } else {
        for (const k of kids) {
          const s = collect(k);
          r.html.push(...s.html); r.text.push(...s.text); r.atts.push(...s.atts);
        }
      }
      return r;
    }
    if (isBodyText(node)) {
      const t = decodeText(leafBytes(node), node.params.charset);
      (node.type === 'text/html' ? r.html : r.text).push(t);
    } else {
      r.atts.push(makeAttachment(node));
    }
    return r;
  }

  function nameAttachments(atts) {
    atts.forEach((a, i) => {
      if (!a.name) {
        const ext = EXT[a.mime] || 'bin';
        a.name = (a.mime.startsWith('image/') ? 'image-' : 'attachment-') + (i + 1) + '.' + ext;
      }
    });
    return atts;
  }

  function emptyMessage(kind) {
    return {
      kind, subject: '', from: [], to: [], cc: [], bcc: [], replyTo: [],
      date: '', messageId: '', headers: [], html: '', text: '', attachments: [], notes: [],
    };
  }

  function parseEml(input) {
    const u8 = toU8(input);
    const root = parseEntity(bytesToBin(u8), 0);
    const res = collect(root);
    const H = n => headerRaw(root.headers, n);
    const msg = emptyMessage('eml');
    msg.subject = decodeHeader(H('subject'));
    msg.from = parseAddresses(H('from'));
    msg.to = parseAddresses(H('to'));
    msg.cc = parseAddresses(H('cc'));
    msg.bcc = parseAddresses(H('bcc'));
    msg.replyTo = parseAddresses(H('reply-to'));
    msg.date = parseDate(H('date'));
    msg.messageId = H('message-id').trim();
    msg.headers = root.headers.map(h => ({ name: h.name, value: decodeHeader(h.raw) }));
    msg.html = res.html.join('\n');
    msg.text = res.text.join('\n\n');
    msg.attachments = nameAttachments(res.atts);
    return msg;
  }

  /* ── Plain .html files ──────────────────────────────────────────────── */

  function decodeEntities(s) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try { return String.fromCodePoint(n); } catch (err) { return m; }
      }
      return named[e.toLowerCase()] || m;
    });
  }

  function decodeHtmlBytes(u8, fallbackCharset) {
    if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) return utf8.decode(u8);
    if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8);
    if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8);
    if (fallbackCharset && decoderFor(fallbackCharset)) return decodeText(u8, fallbackCharset);
    const head = bytesToBin(u8.subarray(0, 4096));
    const m = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head);
    return decodeText(u8, m ? m[1] : '');
  }

  function parseHtml(input, filename) {
    const u8 = toU8(input);
    const msg = emptyMessage('html');
    msg.html = decodeHtmlBytes(u8);
    const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(msg.html);
    const title = t ? decodeEntities(t[1]).replace(/\s+/g, ' ').trim() : '';
    msg.subject = title || String(filename || 'Untitled').replace(/\.[^.]+$/, '');
    msg.untitled = !title;
    return msg;
  }

  /* ── File type sniffing ─────────────────────────────────────────────── */

  function sniff(input, filename) {
    const u8 = toU8(input);
    if (u8.length >= 8 && u8[0] === 0xd0 && u8[1] === 0xcf && u8[2] === 0x11 && u8[3] === 0xe0) return 'msg';
    if (u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b && ((u8[2] === 3 && u8[3] === 4) || (u8[2] === 5 && u8[3] === 6) || (u8[2] === 7 && u8[3] === 8))) return 'zip';
    const ext = (/\.([a-z0-9]+)$/i.exec(filename || '') || [])[1];
    const lower = ext ? ext.toLowerCase() : '';
    if (lower === 'zip') return 'zip';
    let head = bytesToBin(u8.subarray(0, 2048)).replace(/^﻿|^\xef\xbb\xbf/, '').replace(/^\s+/, '');
    if (u8[0] === 0xff && u8[1] === 0xfe) head = new TextDecoder('utf-16le').decode(u8.subarray(0, 2048)).replace(/^﻿?\s*/, '');
    const looksHeaders = /^(From [^\n]*\n)?[A-Za-z][\w-]*:[ \t]?\S/.test(head);
    if (head[0] === '<' && !looksHeaders) return 'html';
    if (looksHeaders) return 'eml';
    if (lower === 'html' || lower === 'htm') return 'html';
    if (lower === 'msg') return 'msg';
    return 'eml';
  }

  return {
    toU8, bytesToBin, binToBytes, decodeText, toText, decoderFor,
    b64ToBin, qpToBin, decodeWords, decodeHeader, parseHeaders, headerRaw,
    parseStructured, parseAddresses, formatAddress, parseDate,
    parseEml, parseHtml, decodeHtmlBytes, decodeEntities, sniff, mimeFromName, emptyMessage,
  };
});
