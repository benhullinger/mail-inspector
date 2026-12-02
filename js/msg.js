/*
 * Mail Inspector — Outlook .msg parser.
 *
 *  • CFB   — Microsoft Compound File Binary reader ([MS-CFB])
 *  • MSG   — MAPI properties → message fields ([MS-OXMSG], [MS-OXPROPS])
 *  • RTF   — compressed RTF ([MS-OXRTFCP]) and HTML/text de-encapsulation
 *            ([MS-OXRTFEX]). Outlook often stores the HTML body only here.
 *
 * Works in the browser (window.Msg) and in Node for the tests (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./mime.js'));
  else root.Msg = factory(root.Mime);
})(typeof self !== 'undefined' ? self : this, function (Mime) {
  'use strict';

  const NOSTREAM = 0xffffffff;
  const MAXREGSECT = 0xfffffffa;
  const utf16 = new TextDecoder('utf-16le');

  /* ══ Compound File Binary ════════════════════════════════════════════ */

  class CFB {
    constructor(input) {
      const u8 = Mime.toU8(input);
      const SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
      if (u8.length < 512 || !SIG.every((b, i) => u8[i] === b)) {
        throw new Error('This is not an Outlook .msg file (compound-file signature missing).');
      }
      this.u8 = u8;
      this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const dv = this.dv;
      const shift = dv.getUint16(30, true);
      if (shift !== 9 && shift !== 12) throw new Error('Unsupported .msg sector size.');
      this.ss = 1 << shift;
      this.mss = 1 << (dv.getUint16(32, true) || 6);
      this.cutoff = dv.getUint32(56, true) || 4096;

      const nFat = dv.getUint32(44, true);
      const fatSecs = [];
      for (let i = 0; i < 109 && fatSecs.length < nFat; i++) {
        const s = dv.getUint32(76 + i * 4, true);
        if (s < MAXREGSECT) fatSecs.push(s);
      }
      let next = dv.getUint32(68, true);
      const seen = new Set();
      const per = this.ss / 4;
      while (next < MAXREGSECT && fatSecs.length < nFat && !seen.has(next)) {
        seen.add(next);
        const off = this.offset(next);
        if (off + this.ss > u8.length) break;
        for (let i = 0; i < per - 1 && fatSecs.length < nFat; i++) {
          const s = dv.getUint32(off + i * 4, true);
          if (s < MAXREGSECT) fatSecs.push(s);
        }
        next = dv.getUint32(off + (per - 1) * 4, true);
      }
      this.fat = this.table(fatSecs.map(s => this.offset(s)), this.ss);

      const dirBytes = this.readChain(dv.getUint32(48, true), Infinity);
      this.dir = [];
      for (let o = 0; o + 128 <= dirBytes.length; o += 128) this.dir.push(dirEntry(dirBytes, o, this.dir.length));
      const root = this.dir[0];
      if (!root || root.type !== 5) throw new Error('This .msg file is damaged (no root storage).');

      this.mini = root.start < MAXREGSECT ? this.readChain(root.start, root.size) : new Uint8Array(0);
      const mfStart = dv.getUint32(60, true);
      const mf = mfStart < MAXREGSECT ? this.readChain(mfStart, Infinity) : new Uint8Array(0);
      this.minifat = this.table([0], mf.length, mf);
    }

    offset(sec) { return (sec + 1) * this.ss; }

    table(offsets, len, src) {
      const u8 = src || this.u8;
      const dv = src ? new DataView(src.buffer, src.byteOffset, src.byteLength) : this.dv;
      const per = len / 4;
      const out = new Uint32Array(offsets.length * per);
      offsets.forEach((off, k) => {
        for (let i = 0; i < per; i++) {
          const p = off + i * 4;
          out[k * per + i] = p + 4 <= u8.length ? dv.getUint32(p, true) : 0xffffffff;
        }
      });
      return out;
    }

    chain(start, fat) {
      const out = [];
      const seen = new Uint8Array(fat.length);
      let s = start;
      while (s < MAXREGSECT && s < fat.length && !seen[s]) { seen[s] = 1; out.push(s); s = fat[s]; }
      return out;
    }

    readChain(start, size) {
      const secs = this.chain(start, this.fat);
      const total = Math.min(secs.length * this.ss, size);
      const out = new Uint8Array(total);
      let pos = 0;
      for (const s of secs) {
        if (pos >= total) break;
        const off = this.offset(s);
        const n = Math.min(this.ss, total - pos, Math.max(0, this.u8.length - off));
        out.set(this.u8.subarray(off, off + n), pos);
        pos += this.ss;
      }
      return out;
    }

    readMini(start, size) {
      const secs = this.chain(start, this.minifat);
      const total = Math.min(secs.length * this.mss, size);
      const out = new Uint8Array(total);
      let pos = 0;
      for (const s of secs) {
        if (pos >= total) break;
        const off = s * this.mss;
        const n = Math.min(this.mss, total - pos, Math.max(0, this.mini.length - off));
        out.set(this.mini.subarray(off, off + n), pos);
        pos += this.mss;
      }
      return out;
    }

    read(e) {
      if (!e || e.type !== 2 || e.start >= MAXREGSECT && e.size === 0) return new Uint8Array(0);
      return e.size < this.cutoff ? this.readMini(e.start, e.size) : this.readChain(e.start, e.size);
    }

    children(id) {
      const out = [];
      const e = this.dir[id];
      if (!e || e.child === NOSTREAM) return out;
      const stack = [e.child];
      const seen = new Set();
      while (stack.length) {
        const i = stack.pop();
        if (i === NOSTREAM || i >= this.dir.length || seen.has(i)) continue;
        seen.add(i);
        const c = this.dir[i];
        if (!c || c.type === 0) continue;
        out.push(c);
        stack.push(c.left, c.right);
      }
      return out;
    }
  }

  function dirEntry(b, o, id) {
    const dv = new DataView(b.buffer, b.byteOffset + o, 128);
    const nameLen = Math.min(64, dv.getUint16(64, true));
    return {
      id,
      name: nameLen > 2 ? utf16.decode(b.subarray(o, o + nameLen - 2)) : '',
      type: b[o + 66],
      left: dv.getUint32(68, true),
      right: dv.getUint32(72, true),
      child: dv.getUint32(76, true),
      start: dv.getUint32(116, true),
      size: dv.getUint32(120, true),
    };
  }

  /* ══ MAPI property storages ══════════════════════════════════════════ */

  const PT = { SHORT: 0x0002, LONG: 0x0003, BOOLEAN: 0x000b, SYSTIME: 0x0040, STRING8: 0x001e, UNICODE: 0x001f, BINARY: 0x0102, OBJECT: 0x000d };

  const CODEPAGES = {
    65001: 'utf-8', 1200: 'utf-16le', 1201: 'utf-16be', 20127: 'us-ascii', 874: 'windows-874',
    932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 10000: 'macintosh',
    20866: 'koi8-r', 21866: 'koi8-u', 50220: 'iso-2022-jp', 50221: 'iso-2022-jp', 50222: 'iso-2022-jp',
    51932: 'euc-jp', 51936: 'gbk', 51949: 'euc-kr', 54936: 'gb18030',
    28591: 'iso-8859-1', 28592: 'iso-8859-2', 28593: 'iso-8859-3', 28594: 'iso-8859-4', 28595: 'iso-8859-5',
    28596: 'iso-8859-6', 28597: 'iso-8859-7', 28598: 'iso-8859-8', 28599: 'iso-8859-9', 28603: 'iso-8859-13', 28605: 'iso-8859-15',
  };
  function cpLabel(cp) {
    if (cp == null) return '';
    if (cp >= 1250 && cp <= 1258) return 'windows-' + cp;
    return CODEPAGES[cp] || '';
  }

  const hex4 = n => n.toString(16).toUpperCase().padStart(4, '0');
  const trimNul = s => String(s || '').replace(/\0+$/, '');

  class Storage {
    constructor(cfb, id, headerSize, codepage) {
      this.cfb = cfb;
      this.id = id;
      this.headerSize = headerSize;
      this.codepage = codepage || 'windows-1252';
      this.kids = new Map();
      for (const c of cfb.children(id)) this.kids.set(c.name.toUpperCase(), c);
      this._props = null;
    }
    entry(name) { return this.kids.get(name.toUpperCase()) || null; }
    props() {
      if (this._props) return this._props;
      const map = new Map();
      const data = this.cfb.read(this.entry('__properties_version1.0'));
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (let o = this.headerSize; o + 16 <= data.length; o += 16) {
        const tag = dv.getUint32(o, true);
        const id = tag >>> 16;
        if (!map.has(id)) map.set(id, { type: tag & 0xffff, dv, o: o + 8 });
      }
      return (this._props = map);
    }
    int(id) {
      const p = this.props().get(id);
      if (!p) return null;
      if (p.type === PT.LONG) return p.dv.getInt32(p.o, true);
      if (p.type === PT.SHORT) return p.dv.getInt16(p.o, true);
      if (p.type === PT.BOOLEAN) return p.dv.getUint8(p.o) ? 1 : 0;
      return null;
    }
    time(id) {
      const p = this.props().get(id);
      if (!p || p.type !== PT.SYSTIME) return '';
      const ms = (p.dv.getUint32(p.o + 4, true) * 4294967296 + p.dv.getUint32(p.o, true)) / 1e4 - 11644473600000;
      return ms > 0 && isFinite(ms) ? new Date(ms).toISOString() : '';
    }
    stream(id, type) { return this.entry('__substg1.0_' + hex4(id) + hex4(type)); }
    str(id) {
      let e = this.stream(id, PT.UNICODE);
      if (e) return trimNul(utf16.decode(this.cfb.read(e)));
      e = this.stream(id, PT.STRING8);
      if (e) return trimNul(Mime.decodeText(this.cfb.read(e), this.codepage));
      return '';
    }
    bin(id) { const e = this.stream(id, PT.BINARY); return e ? this.cfb.read(e) : null; }
  }

  /* ══ Compressed RTF ([MS-OXRTFCP]) ═══════════════════════════════════ */

  const RTF_PREBUF = '{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern ' +
    '\\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n' +
    '\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx';

  let CRC_TABLE = null;
  function crc32(u8, start, end) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        CRC_TABLE[n] = c >>> 0;
      }
    }
    let crc = 0;
    for (let i = start; i < end; i++) crc = (CRC_TABLE[(crc ^ u8[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
    return crc;
  }

  function decompressRtf(input) {
    const u8 = Mime.toU8(input);
    if (u8.length < 16) throw new Error('Compressed RTF is truncated.');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const compSize = dv.getUint32(0, true);
    const rawSize = dv.getUint32(4, true);
    const magic = dv.getUint32(8, true);
    const end = Math.min(u8.length, compSize + 4);
    if (magic === 0x414c454d) return { data: u8.slice(16, 16 + rawSize), crcOk: true }; // "MELA": stored
    if (magic !== 0x75465a4c) throw new Error('Unknown compressed RTF format.'); // "LZFu"
    const crcOk = crc32(u8, 16, end) === dv.getUint32(12, true);

    const dict = new Uint8Array(4096);
    for (let i = 0; i < RTF_PREBUF.length; i++) dict[i] = RTF_PREBUF.charCodeAt(i);
    let wp = RTF_PREBUF.length;
    let out = new Uint8Array(Math.max(rawSize, 256));
    let op = 0;
    const put = b => {
      if (op >= out.length) { const n = new Uint8Array(out.length * 2); n.set(out); out = n; }
      out[op++] = b;
      dict[wp] = b;
      wp = (wp + 1) & 0xfff;
    };
    let ip = 16;
    outer: while (ip < end) {
      const flags = u8[ip++];
      for (let bit = 0; bit < 8; bit++) {
        if (ip >= end) break outer;
        if (flags & (1 << bit)) {
          if (ip + 1 >= end) break outer;
          const word = (u8[ip] << 8) | u8[ip + 1];
          ip += 2;
          const off = word >> 4;
          if (off === wp) break outer; // end-of-stream marker
          const len = (word & 0xf) + 2;
          for (let k = 0; k < len; k++) put(dict[(off + k) & 0xfff]);
        } else {
          put(u8[ip++]);
        }
      }
    }
    return { data: out.slice(0, Math.min(op, rawSize || op)), crcOk };
  }

  /* ══ RTF de-encapsulation ([MS-OXRTFEX]) and RTF → text ══════════════ */

  const SKIP_DEST = new Set(('fonttbl colortbl stylesheet info pict object header footer headerl headerr headerf ' +
    'footerl footerr footerf listtable listoverridetable rsidtbl xmlnstbl themedata colorschememapping ' +
    'latentstyles datastore fldinst generator mmathPr pgdsctbl filetbl revtbl nonshppict shppict bkmkstart ' +
    'bkmkend xe tc txe footnote annotation atnid atnauthor userprops docvar private protusertbl fldtype ' +
    'formfield objdata blipuid sp sn sv shpinst do listpicture ftnsep ftnsepc aftnsep aftnsepc template ' +
    'title subject author operator keywords comment doccomm company category manager hlinkbase falt panose ' +
    'fontemb fontfile passwordhash').split(' '));

  const SYMBOLS = { lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•',
    endash: '–', emdash: '—', emspace: ' ', enspace: ' ', qmspace: ' ' };

  function isAlpha(c) { return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a); }
  function isDigit(c) { return c >= 0x30 && c <= 0x39; }

  function rtfMode(u8) {
    const head = Mime.bytesToBin(u8.subarray(0, Math.min(u8.length, 2048)));
    if (/\\fromhtml\d?/.test(head)) return 'html';
    if (/\\fromtext/.test(head)) return 'text';
    return 'rtf';
  }

  /**
   * One pass over RTF tokens. In html mode, emits the original HTML: text that
   * is not inside \htmlrtf, plus the content of {\*\htmltag} groups.
   * Otherwise emits readable plain text.
   */
  function rtfExtract(u8, html) {
    const n = u8.length;
    const stack = [];
    let st = { skip: false, htmlrtf: false, uc: 1 };
    let i = 0, out = '', pend = [], cp = 'windows-1252', ucSkip = 0;
    let groupStart = false, star = false;
    const NL = html ? '\r\n' : '\n';

    const visible = () => !st.skip && !(html && st.htmlrtf);
    const flush = () => { if (pend.length) { out += Mime.decodeText(Uint8Array.from(pend), cp); pend = []; } };
    const putByte = b => { if (ucSkip > 0) { ucSkip--; return; } if (visible()) pend.push(b); };
    const putStr = s => { if (visible()) { flush(); out += s; } };

    function word(w, p, atStart) {
      const isStar = star;
      star = false;
      if (atStart) {
        if (isStar) {
          if (html && w === 'htmltag' && !st.skip) { st.htmlrtf = false; return; }
          st.skip = true;
          return;
        }
        if (SKIP_DEST.has(w)) { st.skip = true; return; }
      }
      switch (w) {
        case 'htmlrtf': st.htmlrtf = p !== 0; return;
        case 'ansicpg': flush(); cp = cpLabel(p) || cp; return;
        case 'uc': st.uc = p == null ? 1 : p; return;
        case 'u': ucSkip = 0; putStr(String.fromCharCode(p < 0 ? p + 65536 : p)); ucSkip = st.uc; return;
        case 'par': case 'line': putStr(NL); return;
        case 'tab': putStr('\t'); return;
        case 'cell': if (!html) putStr('\t'); return;
        case 'row': if (!html) putStr('\n'); return;
        case 'sect': case 'page': if (!html) putStr('\n\n'); return;
        case 'bin': i += Math.max(0, p || 0); return;
        default: if (SYMBOLS[w]) putStr(SYMBOLS[w]);
      }
    }

    while (i < n) {
      const c = u8[i];
      if (c === 0x7b) { flush(); stack.push(st); st = Object.assign({}, st); i++; groupStart = true; star = false; ucSkip = 0; continue; }
      if (c === 0x7d) { flush(); st = stack.pop() || st; i++; groupStart = false; star = false; ucSkip = 0; continue; }
      if (c === 0x5c) {
        const nx = u8[i + 1];
        if (nx === undefined) break;
        if (isAlpha(nx)) {
          let j = i + 1;
          while (j < n && isAlpha(u8[j]) && j - i <= 32) j++;
          const w = Mime.bytesToBin(u8.subarray(i + 1, j));
          let p = null, k = j;
          if (u8[k] === 0x2d || isDigit(u8[k])) {
            const s = k;
            if (u8[k] === 0x2d) k++;
            while (k < n && isDigit(u8[k])) k++;
            p = parseInt(Mime.bytesToBin(u8.subarray(s, k)), 10);
            if (isNaN(p)) p = null;
          }
          if (u8[k] === 0x20) k++;
          i = k;
          const atStart = groupStart;
          groupStart = false;
          word(w, p, atStart);
          continue;
        }
        i += 2;
        const atStart = groupStart;
        groupStart = false;
        switch (nx) {
          case 0x27: { // \'hh
            const b = parseInt(Mime.bytesToBin(u8.subarray(i, i + 2)), 16);
            i += 2;
            if (!isNaN(b)) putByte(b);
            break;
          }
          case 0x2a: if (atStart) { star = true; groupStart = true; } break; // \*
          case 0x5c: case 0x7b: case 0x7d: putByte(nx); break;
          case 0x7e: putStr(' '); break;
          case 0x5f: putStr('‑'); break;
          case 0x0a: case 0x0d: putStr(NL); break;
          default: break;
        }
        continue;
      }
      i++;
      if (c === 0x0d || c === 0x0a) continue;
      groupStart = false;
      putByte(c);
    }
    flush();
    return out;
  }

  function rtfToBody(rtfBytes) {
    const mode = rtfMode(rtfBytes);
    if (mode === 'html') return { html: rtfExtract(rtfBytes, true), text: '' };
    return { html: '', text: rtfExtract(rtfBytes, false).replace(/\n{3,}/g, '\n\n').trim() };
  }

  /* ══ Message ═════════════════════════════════════════════════════════ */

  const smtpOf = (...c) => c.find(a => a && /@/.test(a) && !/^\/o=/i.test(a)) || '';

  function parseMessage(cfb, storageId, headerSize, depth) {
    const st = new Storage(cfb, storageId, headerSize);
    const cpid = st.int(0x3fde);
    st.codepage = cpLabel(st.int(0x3ffd)) || cpLabel(cpid) || 'windows-1252';
    const msg = Mime.emptyMessage('msg');

    // Internet headers, when Outlook kept them (received mail).
    const transport = st.str(0x007d);
    const raw = transport ? Mime.parseHeaders(transport) : [];
    const H = n => Mime.headerRaw(raw, n);
    msg.headers = raw.map(h => ({ name: h.name, value: Mime.decodeHeader(h.raw) }));

    msg.subject = st.str(0x0037) || Mime.decodeHeader(H('subject'));
    msg.messageClass = st.str(0x001a);

    // Sender. 0x0C1A = name, 0x0C1F = address, 0x5D01 = SMTP address.
    // (v1 read 0x0C1E, the address *type*, so From showed "<SMTP>".)
    const senderName = st.str(0x0c1a) || st.str(0x0042);
    const senderAddr = smtpOf(st.str(0x5d01), st.str(0x0c1f), st.str(0x5d02), st.str(0x0065));
    const hdrFrom = Mime.parseAddresses(H('from'));
    if (senderAddr || senderName) msg.from = [{ name: senderName === senderAddr ? '' : senderName, address: senderAddr || (hdrFrom[0] && hdrFrom[0].address) || '' }];
    else msg.from = hdrFrom;

    // Recipients live in __recip_version1.0_#XXXXXXXX storages.
    const kids = cfb.children(storageId);
    const recips = kids
      .filter(e => e.type === 1 && /^__recip_version1\.0_#/i.test(e.name))
      .map(e => {
        const r = new Storage(cfb, e.id, 8, st.codepage);
        const t = r.int(0x0c15);
        return {
          idx: parseInt(e.name.split('#')[1], 16) || 0,
          type: t == null ? 1 : t,
          name: r.str(0x3001),
          address: smtpOf(r.str(0x39fe), r.str(0x3003)),
        };
      })
      .sort((a, b) => a.idx - b.idx);
    const pick = t => recips.filter(r => r.type === t).map(r => ({ name: r.name === r.address ? '' : r.name, address: r.address }));
    if (recips.length) {
      msg.to = pick(1); msg.cc = pick(2); msg.bcc = pick(3);
    } else {
      msg.to = Mime.parseAddresses(H('to'));
      msg.cc = Mime.parseAddresses(H('cc'));
      if (!msg.to.length && st.str(0x0e04)) msg.to = st.str(0x0e04).split(';').map(s => ({ name: s.trim(), address: '' })).filter(a => a.name);
      if (!msg.cc.length && st.str(0x0e03)) msg.cc = st.str(0x0e03).split(';').map(s => ({ name: s.trim(), address: '' })).filter(a => a.name);
    }
    msg.replyTo = Mime.parseAddresses(H('reply-to'));
    msg.date = st.time(0x0039) || st.time(0x0e06) || Mime.parseDate(H('date')) || st.time(0x3007);
    msg.messageId = st.str(0x1035) || H('message-id').trim();

    // Body: PR_HTML → HTML inside compressed RTF → PR_BODY → RTF as text.
    msg.text = st.str(0x1000);
    const htmlBytes = st.bin(0x1013);
    if (htmlBytes && htmlBytes.length) msg.html = trimNul(Mime.decodeHtmlBytes(htmlBytes, cpLabel(cpid)));
    else msg.html = st.str(0x1013);
    if (!msg.html) {
      const rtfC = st.bin(0x1009);
      if (rtfC && rtfC.length) {
        try {
          const { data, crcOk } = decompressRtf(rtfC);
          const body = rtfToBody(data);
          if (body.html) { msg.html = body.html; msg.notes.push('The HTML body was recovered from Outlook’s compressed RTF copy.'); }
          else if (!msg.text && body.text) { msg.text = body.text; msg.notes.push('The text body was converted from RTF.'); }
          if (!crcOk) msg.notes.push('The compressed RTF body failed its checksum; the content may be incomplete.');
        } catch (err) {
          msg.notes.push('The RTF body could not be read: ' + err.message);
        }
      }
    }

    // Attachments live in __attach_version1.0_#XXXXXXXX storages.
    // (v1 looked for "__attach_#NNN", which never matches.)
    const attEntries = kids
      .filter(e => e.type === 1 && /^__attach_version1\.0_#/i.test(e.name))
      .sort((a, b) => (parseInt(a.name.split('#')[1], 16) || 0) - (parseInt(b.name.split('#')[1], 16) || 0));
    for (const e of attEntries) {
      const a = new Storage(cfb, e.id, 8, st.codepage);
      const method = a.int(0x3705);
      const name = a.str(0x3707) || a.str(0x3704) || a.str(0x3001);
      const hidden = a.int(0x7ffe) === 1;
      const base = {
        contentId: a.str(0x3712).replace(/^<|>$/g, '').trim(),
        contentLocation: a.str(0x3713),
        inline: hidden || ((a.int(0x3714) || 0) & 4) !== 0,
      };
      if (method === 5) {
        const sub = a.entry('__substg1.0_3701000D');
        let message = null;
        if (sub && depth < 8) {
          try { message = parseMessage(cfb, sub.id, 24, depth + 1); } catch (err) { message = null; }
        }
        const title = name || (message && message.subject) || 'Attached message';
        msg.attachments.push(Object.assign(base, {
          name: /\.msg$/i.test(title) ? title : title + '.msg',
          mime: 'application/vnd.ms-outlook', size: 0, data: null, isMessage: true, message,
        }));
      } else {
        const data = a.bin(0x3701) || new Uint8Array(0);
        const fname = name || 'attachment-' + (msg.attachments.length + 1);
        msg.attachments.push(Object.assign(base, {
          name: fname,
          mime: (a.str(0x370e) || '').toLowerCase() || Mime.mimeFromName(fname),
          size: data.length, data, isMessage: false,
        }));
      }
    }
    return msg;
  }

  function parse(input) {
    const cfb = new CFB(input);
    return parseMessage(cfb, 0, 32, 0);
  }

  return { CFB, parse, decompressRtf, rtfToBody, rtfExtract, crc32, cpLabel, RTF_PREBUF };
});
