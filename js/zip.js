/*
 * Mail Inspector — zip archives and HTML email bundles.
 *
 *  • read()        reads a .zip: stored and deflated files, zip64, UTF-8 and
 *                  old DOS (CP437) file names, data descriptors, prepended data
 *  • inflateRaw()  DEFLATE decoder (RFC 1951). Synchronous, so parsing a
 *                  saved email never has to wait.
 *  • build()       writes an uncompressed .zip (used for dropped folders)
 *  • openBundle()  turns a zip holding index.html and an assets folder into a
 *                  message: the HTML is the body, the other files are its
 *                  attachments, and every file the HTML points to is checked
 *
 * Works in the browser (window.Zip) and in Node for the tests (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./mime.js'));
  else root.Zip = factory(root.Mime);
})(typeof self !== 'undefined' ? self : this, function (Mime) {
  'use strict';

  /* ── CRC-32 (the zip / PNG one) ────────────────────────────────────── */

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /* ── DEFLATE ───────────────────────────────────────────────────────── */

  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073,
    4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  // Canonical Huffman code → lookup table indexed by the next `max` input bits
  // (least significant bit first). Each entry is symbol << 4 | code length; 0 = no code.
  function huffman(lengths, n) {
    const count = new Uint16Array(16);
    let max = 0;
    for (let i = 0; i < n; i++) { count[lengths[i]]++; if (lengths[i] > max) max = lengths[i]; }
    if (!max) return { table: new Uint32Array(2), max: 1 };
    count[0] = 0;
    const next = new Uint16Array(16);
    let code = 0;
    for (let len = 1; len <= 15; len++) { code = (code + count[len - 1]) << 1; next[len] = code; }
    const size = 1 << max;
    const table = new Uint32Array(size);
    for (let s = 0; s < n; s++) {
      const len = lengths[s];
      if (!len) continue;
      let c = next[len]++, r = 0;
      for (let i = 0; i < len; i++) { r = (r << 1) | (c & 1); c >>>= 1; }
      for (let j = r; j < size; j += 1 << len) table[j] = (s << 4) | len;
    }
    return { table, max };
  }

  let FIXED = null;
  function fixedTables() {
    if (!FIXED) {
      const lit = new Uint8Array(288);
      lit.fill(8, 0, 144); lit.fill(9, 144, 256); lit.fill(7, 256, 280); lit.fill(8, 280, 288);
      FIXED = [huffman(lit, 288), huffman(new Uint8Array(30).fill(5), 30)];
    }
    return FIXED;
  }

  function inflateRaw(src, sizeHint) {
    let out = new Uint8Array(sizeHint > 0 ? sizeHint : Math.max(1024, src.length * 3));
    let op = 0, ip = 0, buf = 0, cnt = 0;
    const fail = () => { throw new Error('The compressed data is damaged.'); };
    const room = n => {
      if (op + n <= out.length) return;
      let size = out.length * 2;
      while (size < op + n) size *= 2;
      const bigger = new Uint8Array(size);
      bigger.set(out.subarray(0, op));
      out = bigger;
    };
    const bits = n => {
      while (cnt < n) { if (ip >= src.length) fail(); buf |= src[ip++] << cnt; cnt += 8; }
      const v = buf & ((1 << n) - 1);
      buf >>>= n; cnt -= n;
      return v;
    };
    const sym = h => {
      while (cnt < h.max && ip < src.length) { buf |= src[ip++] << cnt; cnt += 8; }
      const e = h.table[buf & ((1 << h.max) - 1)], len = e & 15;
      if (!len || len > cnt) fail();
      buf >>>= len; cnt -= len;
      return e >>> 4;
    };

    let last;
    do {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        // Stored block: drop to a byte boundary and hand back bytes read ahead.
        const drop = cnt & 7;
        buf >>>= drop; cnt -= drop;
        ip -= cnt >> 3; buf = 0; cnt = 0;
        if (ip + 4 > src.length) fail();
        const len = src[ip] | (src[ip + 1] << 8), nlen = src[ip + 2] | (src[ip + 3] << 8);
        if ((len ^ 0xffff) !== nlen) fail();
        ip += 4;
        if (ip + len > src.length) fail();
        room(len);
        out.set(src.subarray(ip, ip + len), op);
        op += len; ip += len;
      } else if (type === 1 || type === 2) {
        let lit, dist;
        if (type === 1) [lit, dist] = fixedTables();
        else {
          const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
          const cl = new Uint8Array(19);
          for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
          const clh = huffman(cl, 19);
          const total = hlit + hdist, lens = new Uint8Array(total);
          for (let i = 0; i < total;) {
            const s = sym(clh);
            if (s < 16) { lens[i++] = s; continue; }
            let rep, val = 0;
            if (s === 16) { if (!i) fail(); val = lens[i - 1]; rep = 3 + bits(2); }
            else if (s === 17) rep = 3 + bits(3);
            else rep = 11 + bits(7);
            if (i + rep > total) fail();
            lens.fill(val, i, i + rep);
            i += rep;
          }
          lit = huffman(lens.subarray(0, hlit), hlit);
          dist = huffman(lens.subarray(hlit), hdist);
        }
        for (;;) {
          let s = sym(lit);
          if (s < 256) { if (op >= out.length) room(1); out[op++] = s; continue; }
          if (s === 256) break;
          s -= 257;
          if (s >= 29) fail();
          const len = LBASE[s] + (LEXT[s] ? bits(LEXT[s]) : 0);
          const ds = sym(dist);
          if (ds >= 30) fail();
          const d = DBASE[ds] + (DEXT[ds] ? bits(DEXT[ds]) : 0);
          if (d > op) fail();
          room(len);
          for (let k = 0; k < len; k++, op++) out[op] = out[op - d];
        }
      } else fail();
    } while (!last);
    return op === out.length ? out : out.slice(0, op);
  }

  /* ── Reading a zip ─────────────────────────────────────────────────── */

  // Upper half of IBM code page 437, used for names when the UTF-8 flag is off.
  const CP437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
    'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

  function decodeName(bytes, utf8) {
    if (utf8) return new TextDecoder('utf-8').decode(bytes);
    // macOS and many tools write UTF-8 without setting the flag.
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { /* not UTF-8 */ }
    let s = '';
    for (const b of bytes) s += b < 128 ? String.fromCharCode(b) : CP437[b - 128];
    return s;
  }

  function read(input) {
    const u8 = Mime.toU8(input);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const u16 = o => dv.getUint16(o, true), u32 = o => dv.getUint32(o, true);
    const u64 = o => u32(o) + u32(o + 4) * 0x100000000;
    const bad = () => new Error('This zip file is damaged or incomplete.');

    let eocd = -1;
    for (let i = u8.length - 22, stop = Math.max(0, u8.length - 22 - 0xffff); i >= stop; i--) {
      if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 5 && u8[i + 3] === 6) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('This isn’t a zip file, or it is incomplete.');
    let count = u16(eocd + 10), cdSize = u32(eocd + 12), cdOff = u32(eocd + 16);
    if ((count === 0xffff || cdOff === 0xffffffff || cdSize === 0xffffffff) && eocd >= 20 && u32(eocd - 20) === 0x07064b50) {
      const z = u64(eocd - 12);
      if (z + 56 <= u8.length && u32(z) === 0x06064b50) { count = u64(z + 32); cdSize = u64(z + 40); cdOff = u64(z + 48); }
    }
    // Data in front of the archive (self-extractors) shifts every offset.
    let shift = 0;
    if (count && (cdOff + 4 > u8.length || u32(cdOff) !== 0x02014b50)) shift = eocd - cdSize - cdOff;

    const entries = [];
    let p = cdOff + shift;
    for (let k = 0; k < count; k++) {
      if (p < 0 || p + 46 > u8.length || u32(p) !== 0x02014b50) throw bad();
      const flags = u16(p + 8), method = u16(p + 10), crc = u32(p + 16);
      let csize = u32(p + 20), usize = u32(p + 24), offset = u32(p + 42);
      const nlen = u16(p + 28), xlen = u16(p + 30), clen = u16(p + 32);
      let unicodeName = null;
      for (let x = p + 46 + nlen, end = x + xlen; x + 4 <= end;) {
        const id = u16(x), sz = u16(x + 2), d = x + 4;
        if (id === 0x0001) {
          let q = d;
          if (usize === 0xffffffff) { usize = u64(q); q += 8; }
          if (csize === 0xffffffff) { csize = u64(q); q += 8; }
          if (offset === 0xffffffff) offset = u64(q);
        } else if (id === 0x7075 && sz > 5 && u8[d] === 1) {
          unicodeName = new TextDecoder('utf-8').decode(u8.subarray(d + 5, d + sz));
        }
        x = d + sz;
      }
      const name = (unicodeName || decodeName(u8.subarray(p + 46, p + 46 + nlen), flags & 0x800)).replace(/\\/g, '/');
      entries.push({ name, dir: name.endsWith('/'), method, flags, crc, csize, usize, offset: offset + shift });
      p += 46 + nlen + xlen + clen;
    }

    function data(e) {
      const o = e.offset;
      if (o < 0 || o + 30 > u8.length || u32(o) !== 0x04034b50) throw new Error(`Couldn’t find ${e.name} inside the zip.`);
      if (e.flags & 1) throw new Error(`${e.name} is password-protected.`);
      const start = o + 30 + u16(o + 26) + u16(o + 28);
      if (start + e.csize > u8.length) throw new Error(`${e.name} is cut off. The zip may be incomplete.`);
      const raw = u8.subarray(start, start + e.csize);
      let out;
      if (e.method === 0) out = raw.slice();
      else if (e.method === 8) out = inflateRaw(raw, e.usize);
      else throw new Error(`${e.name} uses a kind of compression this app can’t open (method ${e.method}).`);
      e.crcOk = crc32(out) === e.crc;
      return out;
    }

    return { entries, data };
  }

  /* ── Writing an uncompressed zip ───────────────────────────────────── */

  // files: [{ name, data }]. Names are stored as UTF-8.
  function build(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = Mime.toU8(f.data), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true);
      h.setUint16(12, 33, true); // 1 Jan 1980
      h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
      h.setUint16(26, name.length, true);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true);
      c.setUint16(14, 33, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
      c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
      parts.push(new Uint8Array(h.buffer), name, data);
      central.push(new Uint8Array(c.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((n, b) => n + b.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
    const all = parts.concat(central, [new Uint8Array(e.buffer)]);
    const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
    let at = 0;
    for (const b of all) { out.set(b, at); at += b.length; }
    return out;
  }

  /* ── Paths and references ──────────────────────────────────────────── */

  const JUNK = /(^|\/)(__MACOSX\/|\._)|(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i;
  const isJunk = name => JUNK.test(name);
  const dirOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const baseName = p => p.slice(p.lastIndexOf('/') + 1);
  const depth = p => p.split('/').length;

  function joinPath(base, ref) {
    const out = [];
    for (const s of ((base ? base + '/' : '') + ref).split('/')) {
      if (!s || s === '.') continue;
      if (s === '..') out.pop();
      else out.push(s);
    }
    return out.join('/');
  }

  const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
  const TEMPLATE = /\{\{|\{%|\*\||%%|\$\{|\[\[|<%/;
  // A path to a file next to the HTML, not a URL, anchor or template tag.
  function isLocalRef(ref) {
    const r = String(ref || '').trim();
    return !!r && !SCHEME.test(r) && !r.startsWith('//') && r[0] !== '#' && !TEMPLATE.test(r);
  }

  // Returns (baseDir, ref) → { index, exact } | null for the given zip paths.
  // Exact names first, then a match that ignores upper/lower case.
  function finder(paths) {
    const exact = new Map(), lower = new Map();
    paths.forEach((p, i) => {
      exact.set(p, i);
      if (!lower.has(p.toLowerCase())) lower.set(p.toLowerCase(), i);
    });
    return (base, ref) => {
      if (!isLocalRef(ref)) return null;
      const raw = String(ref).trim().replace(/\\/g, '/').replace(/[?#].*$/, '');
      let decoded = raw;
      try { decoded = decodeURIComponent(raw); } catch (e) { /* keep */ }
      const tries = [];
      for (const v of decoded === raw ? [raw] : [decoded, raw]) {
        tries.push(joinPath(base, v));
        if (v[0] === '/') tries.push(joinPath('', v));
      }
      for (const t of tries) if (exact.has(t)) return { index: exact.get(t), exact: true };
      for (const t of tries) if (lower.has(t.toLowerCase())) return { index: lower.get(t.toLowerCase()), exact: false };
      return null;
    };
  }

  const URL_RE = /url\(\s*(['"]?)([^'")]*?)\1\s*\)/gi;

  function cssRefs(css) {
    const out = [];
    let m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(css))) if (isLocalRef(m[2])) out.push({ ref: m[2].trim(), kind: 'css' });
    return out;
  }

  function rewriteCssUrls(css, fn) {
    return css.replace(URL_RE, (m, q, ref) => {
      const u = isLocalRef(ref) ? fn(ref.trim()) : null;
      return u ? `url("${u}")` : m;
    });
  }

  function attrsOf(s) {
    const out = {};
    const re = /([^\s=/"']+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let m;
    while ((m = re.exec(s))) {
      const k = m[1].toLowerCase();
      if (!(k in out)) out[k] = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] != null ? m[4] : '';
    }
    return out;
  }

  // Every local file the HTML points to: images, backgrounds, stylesheets, and
  // url() in styles. Outlook-only VML inside conditional comments counts too.
  function htmlRefs(html) {
    const refs = [];
    const push = (ref, kind) => {
      const r = Mime.decodeEntities(String(ref || '')).trim();
      if (isLocalRef(r)) refs.push({ ref: r, kind });
    };
    const tagRe = /<([a-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
    let m;
    while ((m = tagRe.exec(html))) {
      const tag = m[1].toLowerCase(), at = attrsOf(m[2]);
      if (at.src) push(at.src, tag === 'img' ? 'image' : 'file');
      if (at.background) push(at.background, 'image');
      if (at.poster) push(at.poster, 'image');
      if (at.srcset) at.srcset.split(',').forEach(c => push(c.trim().split(/\s+/)[0], 'image'));
      if (tag === 'link' && at.href && /\bstylesheet\b/i.test(at.rel || '')) push(at.href, 'stylesheet');
    }
    for (const r of cssRefs(html.replace(/&quot;|&#0*34;/gi, '"').replace(/&apos;|&#0*39;/gi, '\''))) push(r.ref, 'css');
    return refs;
  }

  /* ── Bundles: index.html + assets ──────────────────────────────────── */

  // What a zip holds that can be opened: index.html pages (any HTML when
  // there is no index.html), otherwise emails.
  function contents(input) {
    const zip = read(input);
    const files = zip.entries.filter(e => !e.dir && !isJunk(e.name));
    const byDepth = (a, b) => depth(a.name) - depth(b.name) || a.name.localeCompare(b.name);
    const html = files.filter(e => /\.html?$/i.test(e.name));
    const index = html.filter(e => /^index\.html?$/i.test(baseName(e.name)));
    return {
      zip,
      files,
      pages: (index.length ? index : html).sort(byDepth).map(e => e.name),
      emails: files.filter(e => /\.(eml|msg|emlx)$/i.test(e.name)).sort(byDepth).map(e => e.name),
    };
  }

  function openBundle(input, zipName, entry) {
    const c = contents(input);
    const page = entry || c.pages[0];
    const pick = c.files.find(e => e.name === page);
    if (!pick) throw new Error(entry ? `${entry} isn’t in this zip.` : 'There’s no .html file in this zip.');
    const base = dirOf(pick.name);
    const zipLabel = String(zipName || 'Email').replace(/\.zip$/i, '');
    const label = /^index\.html?$/i.test(baseName(pick.name)) ? (base ? baseName(base) : zipLabel) : baseName(pick.name);
    const msg = Mime.parseHtml(c.zip.data(pick), label);
    const notes = [];

    let atts = c.files.filter(e => e !== pick).map(e => {
      let data = null;
      try {
        data = c.zip.data(e);
        if (!e.crcOk) notes.push(`${e.name} may be damaged: its checksum doesn’t match.`);
      } catch (err) { notes.push(err.message); }
      return {
        name: base && e.name.startsWith(base + '/') ? e.name.slice(base.length + 1) : e.name,
        path: e.name, mime: Mime.mimeFromName(e.name), size: data ? data.length : e.usize, data,
        contentId: '', contentLocation: '', inline: false, isMessage: /\.(eml|msg)$/i.test(e.name),
      };
    });

    const find = finder(atts.map(a => a.path));
    const used = new Set(), missing = [], caseMismatch = [];
    let css = '';
    const check = (dir, r, from) => {
      const hit = find(dir, r.ref);
      if (!hit) {
        if (!missing.some(x => x.ref === r.ref)) missing.push({ ref: r.ref, kind: r.kind, from });
        return null;
      }
      const att = atts[hit.index];
      if (!hit.exact && !caseMismatch.some(x => x.actual === att.name)) caseMismatch.push({ ref: r.ref, actual: att.name, from });
      used.add(att.path);
      return att;
    };
    for (const r of htmlRefs(msg.html)) {
      const att = check(base, r, pick.name);
      if (att && r.kind === 'stylesheet' && att.data) {
        const text = Mime.decodeText(att.data, 'utf-8');
        css += text + '\n';
        for (const cr of cssRefs(text)) check(dirOf(att.path), cr, att.path);
      }
    }
    // A zip with several emails in their own folders: keep each to its own files.
    if (c.pages.length > 1 && base) atts = atts.filter(a => a.path.startsWith(base + '/') || used.has(a.path));

    msg.attachments = atts;
    msg.notes = notes;
    msg.bundle = {
      name: String(zipName || ''), entry: pick.name, base, pages: c.pages.length,
      used: [...used], missing, caseMismatch, css,
      unused: atts.filter(a => !used.has(a.path) && !/\.html?$/i.test(a.path)).map(a => a.name),
    };
    return msg;
  }

  return {
    crc32, inflateRaw, read, build, contents, openBundle,
    finder, htmlRefs, cssRefs, rewriteCssUrls, isLocalRef, isJunk, dirOf, joinPath, CP437,
  };
});
