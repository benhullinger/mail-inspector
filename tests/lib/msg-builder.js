'use strict';
/*
 * Builds Outlook .msg files ([MS-OXMSG] layout) for tests, plus a reference
 * LZFu compressor for compressed RTF ([MS-OXRTFCP]). Test-only code.
 */
const { buildCfb, concat } = require('./cfb-writer.js');
const { RTF_PREBUF, crc32 } = require('../../js/msg.js');

const hex4 = n => n.toString(16).toUpperCase().padStart(4, '0');
const utf16 = s => { const u = new Uint8Array(s.length * 2); for (let i = 0; i < s.length; i++) { u[i * 2] = s.charCodeAt(i) & 0xff; u[i * 2 + 1] = s.charCodeAt(i) >> 8; } return u; };
const latin1 = s => Uint8Array.from(s, c => c.charCodeAt(0) & 0xff);

function filetime(date) {
  const ft = BigInt(date.getTime() + 11644473600000) * 10000n;
  return [Number(ft & 0xffffffffn), Number(ft >> 32n)];
}

/**
 * spec: {
 *   str:  { [propId]: string }            → PT_UNICODE streams
 *   str8: { [propId]: Uint8Array }        → PT_STRING8 streams (raw bytes)
 *   bin:  { [propId]: Uint8Array }        → PT_BINARY streams
 *   long: { [propId]: number }, bool: { [propId]: boolean }, time: { [propId]: Date }
 *   recipients: [spec], attachments: [spec + { embedded: spec }]
 * }
 */
function storageChildren(spec, kind) {
  const kids = [];
  const fixed = [];
  const variable = [];
  for (const [id, v] of Object.entries(spec.str || {})) {
    const data = utf16(v); // Outlook stores no terminator; the size field counts one.
    kids.push({ name: `__substg1.0_${hex4(+id)}001F`, data });
    variable.push([+id, 0x001f, data.length + 2]);
  }
  for (const [id, v] of Object.entries(spec.str8 || {})) {
    kids.push({ name: `__substg1.0_${hex4(+id)}001E`, data: v });
    variable.push([+id, 0x001e, v.length]);
  }
  for (const [id, v] of Object.entries(spec.bin || {})) {
    kids.push({ name: `__substg1.0_${hex4(+id)}0102`, data: v });
    variable.push([+id, 0x0102, v.length]);
  }
  for (const [id, v] of Object.entries(spec.long || {})) fixed.push([+id, 0x0003, [v >>> 0, 0]]);
  for (const [id, v] of Object.entries(spec.bool || {})) fixed.push([+id, 0x000b, [v ? 1 : 0, 0]]);
  for (const [id, v] of Object.entries(spec.time || {})) fixed.push([+id, 0x0040, filetime(v)]);

  const recips = spec.recipients || [];
  const atts = spec.attachments || [];
  const headerSize = kind === 'top' ? 32 : kind === 'embedded' ? 24 : 8;
  const props = new Uint8Array(headerSize + 16 * (fixed.length + variable.length));
  const dv = new DataView(props.buffer);
  if (kind === 'top' || kind === 'embedded') {
    dv.setUint32(8, recips.length, true);
    dv.setUint32(12, atts.length, true);
    dv.setUint32(16, recips.length, true);
    dv.setUint32(20, atts.length, true);
  }
  let o = headerSize;
  for (const [id, type, [lo, hi]] of fixed) {
    dv.setUint32(o, (id << 16 | type) >>> 0, true); dv.setUint32(o + 4, 6, true);
    dv.setUint32(o + 8, lo, true); dv.setUint32(o + 12, hi, true); o += 16;
  }
  for (const [id, type, size] of variable) {
    dv.setUint32(o, (id << 16 | type) >>> 0, true); dv.setUint32(o + 4, 6, true);
    dv.setUint32(o + 8, size, true); o += 16;
  }
  kids.push({ name: '__properties_version1.0', data: props });

  recips.forEach((r, i) => kids.push({ name: `__recip_version1.0_#${i.toString(16).toUpperCase().padStart(8, '0')}`, children: storageChildren(r, 'sub') }));
  atts.forEach((a, i) => {
    const children = storageChildren(a, 'sub');
    if (a.embedded) children.push({ name: '__substg1.0_3701000D', children: storageChildren(a.embedded, 'embedded') });
    kids.push({ name: `__attach_version1.0_#${i.toString(16).toUpperCase().padStart(8, '0')}`, children });
  });
  if (kind === 'top') {
    kids.push({
      name: '__nameid_version1.0',
      children: [
        { name: '__substg1.0_00020102', data: new Uint8Array(0) },
        { name: '__substg1.0_00030102', data: new Uint8Array(0) },
        { name: '__substg1.0_00040102', data: new Uint8Array(0) },
      ],
    });
  }
  return kids;
}

function buildMsg(spec) {
  return buildCfb({ name: 'Root Entry', children: storageChildren(spec, 'top') });
}

/* Reference LZFu compressor (greedy, brute-force match search). */
function compressRtf(input) {
  const u8 = input instanceof Uint8Array ? input : latin1(input);
  const dict = new Uint8Array(4096);
  for (let i = 0; i < RTF_PREBUF.length; i++) dict[i] = RTF_PREBUF.charCodeAt(i);
  let wp = RTF_PREBUF.length;
  const out = [];
  let i = 0, done = false;
  while (!done) {
    const ctrlPos = out.length;
    out.push(0);
    let ctrl = 0;
    for (let bit = 0; bit < 8; bit++) {
      if (i >= u8.length) {
        ctrl |= 1 << bit;
        out.push((wp >> 4) & 0xff, (wp & 0xf) << 4);
        done = true;
        break;
      }
      let bestLen = 0, bestOff = 0;
      for (let off = 0; off < 4096; off++) {
        if (off === wp) continue;
        let len = 0;
        while (len < 17 && i + len < u8.length) {
          const pos = (off + len) & 0xfff;
          const d = (pos - wp) & 0xfff;
          const v = d < len ? u8[i + d] : dict[pos];
          if (v !== u8[i + len]) break;
          len++;
        }
        if (len > bestLen) { bestLen = len; bestOff = off; if (len === 17) break; }
      }
      if (bestLen >= 2) {
        ctrl |= 1 << bit;
        out.push(bestOff >> 4, ((bestOff & 0xf) << 4) | (bestLen - 2));
        for (let k = 0; k < bestLen; k++) { dict[wp] = u8[i + k]; wp = (wp + 1) & 0xfff; }
        i += bestLen;
      } else {
        out.push(u8[i]);
        dict[wp] = u8[i]; wp = (wp + 1) & 0xfff;
        i++;
      }
    }
    out[ctrlPos] = ctrl;
  }
  const body = Uint8Array.from(out);
  const head = new Uint8Array(16);
  const dv = new DataView(head.buffer);
  dv.setUint32(0, body.length + 12, true);
  dv.setUint32(4, u8.length, true);
  dv.setUint32(8, 0x75465a4c, true);
  dv.setUint32(12, crc32(body, 0, body.length), true);
  return concat([head, body]);
}

module.exports = { buildMsg, compressRtf, utf16, latin1 };
