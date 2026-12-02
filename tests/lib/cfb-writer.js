'use strict';
/*
 * Minimal Compound File Binary (v3, 512-byte sectors) writer — test-only.
 * Used to build .msg fixtures without depending on Outlook.
 *
 * tree: { name: 'Root Entry', children: [ { name, data: Uint8Array } | { name, children: [...] } ] }
 */

const ENDOFCHAIN = 0xfffffffe, FREESECT = 0xffffffff, FATSECT = 0xfffffffd, NOSTREAM = 0xffffffff;
const SS = 512, MSS = 64, CUTOFF = 4096;

function cfbCompare(a, b) {
  if (a.length !== b.length) return a.length - b.length;
  const A = a.toUpperCase(), B = b.toUpperCase();
  return A < B ? -1 : A > B ? 1 : 0;
}

function buildCfb(tree) {
  const entries = [];
  function add(node, type) {
    const e = { name: node.name, type, node, left: NOSTREAM, right: NOSTREAM, child: NOSTREAM, start: ENDOFCHAIN, size: 0 };
    e.id = entries.length;
    entries.push(e);
    if (node.children) {
      const ids = node.children.map(c => add(c, c.children ? 1 : 2));
      ids.sort((x, y) => cfbCompare(entries[x].name, entries[y].name));
      const balance = (lo, hi) => {
        if (lo > hi) return NOSTREAM;
        const mid = (lo + hi) >> 1;
        const e2 = entries[ids[mid]];
        e2.left = balance(lo, mid - 1);
        e2.right = balance(mid + 1, hi);
        return e2.id;
      };
      e.child = balance(0, ids.length - 1);
    }
    return e.id;
  }
  add(tree, 5);

  // Mini stream and big streams.
  const miniChunks = [], miniFat = [], bigStreams = [];
  let miniSectors = 0;
  for (const e of entries) {
    if (e.type !== 2) continue;
    const data = e.node.data || new Uint8Array(0);
    e.size = data.length;
    if (data.length === 0) { e.start = ENDOFCHAIN; continue; }
    if (data.length < CUTOFF) {
      const n = Math.ceil(data.length / MSS);
      e.start = miniSectors;
      for (let i = 0; i < n; i++) miniFat.push(i === n - 1 ? ENDOFCHAIN : miniSectors + i + 1);
      const padded = new Uint8Array(n * MSS);
      padded.set(data);
      miniChunks.push(padded);
      miniSectors += n;
    } else {
      bigStreams.push(e);
    }
  }
  const miniStream = concat(miniChunks);

  const dirSecs = Math.ceil(entries.length * 128 / SS);
  const miniFatSecs = Math.ceil(miniFat.length * 4 / SS);
  const miniStreamSecs = Math.ceil(miniStream.length / SS);
  const bigSecs = bigStreams.reduce((n, e) => n + Math.ceil(e.size / SS), 0);
  let fatSecs = 1;
  while (fatSecs * (SS / 4) < fatSecs + dirSecs + miniFatSecs + miniStreamSecs + bigSecs) fatSecs++;
  if (fatSecs > 109) throw new Error('fixture too large for this writer');

  const total = fatSecs + dirSecs + miniFatSecs + miniStreamSecs + bigSecs;
  const fat = new Array(fatSecs * (SS / 4)).fill(FREESECT);
  let cursor = 0;
  const allocate = count => {
    if (!count) return ENDOFCHAIN;
    const start = cursor;
    for (let i = 0; i < count; i++) fat[cursor + i] = i === count - 1 ? ENDOFCHAIN : cursor + i + 1;
    cursor += count;
    return start;
  };
  for (let i = 0; i < fatSecs; i++) fat[cursor++] = FATSECT;
  const dirStart = allocate(dirSecs);
  const miniFatStart = allocate(miniFatSecs);
  const miniStreamStart = allocate(miniStreamSecs);
  for (const e of bigStreams) e.start = allocate(Math.ceil(e.size / SS));

  entries[0].start = miniStream.length ? miniStreamStart : ENDOFCHAIN;
  entries[0].size = miniStream.length;

  const file = new Uint8Array(SS * (1 + total));
  const dv = new DataView(file.buffer);
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => { file[i] = b; });
  dv.setUint16(24, 0x003e, true);
  dv.setUint16(26, 3, true);
  dv.setUint16(28, 0xfffe, true);
  dv.setUint16(30, 9, true);
  dv.setUint16(32, 6, true);
  dv.setUint32(44, fatSecs, true);
  dv.setUint32(48, dirStart, true);
  dv.setUint32(56, CUTOFF, true);
  dv.setUint32(60, miniFatSecs ? miniFatStart : ENDOFCHAIN, true);
  dv.setUint32(64, miniFatSecs, true);
  dv.setUint32(68, ENDOFCHAIN, true);
  dv.setUint32(72, 0, true);
  for (let i = 0; i < 109; i++) dv.setUint32(76 + i * 4, i < fatSecs ? i : FREESECT, true);

  const off = s => (s + 1) * SS;
  fat.forEach((v, i) => dv.setUint32(off(0) + i * 4, v, true));

  for (let i = 0; i < dirSecs * (SS / 128); i++) {
    const o = off(dirStart) + i * 128;
    const e = entries[i];
    if (!e) {
      dv.setUint32(o + 68, NOSTREAM, true); dv.setUint32(o + 72, NOSTREAM, true); dv.setUint32(o + 76, NOSTREAM, true);
      continue;
    }
    for (let k = 0; k < e.name.length; k++) dv.setUint16(o + k * 2, e.name.charCodeAt(k), true);
    dv.setUint16(o + 64, (e.name.length + 1) * 2, true);
    file[o + 66] = e.type;
    file[o + 67] = 1; // black
    dv.setUint32(o + 68, e.left, true);
    dv.setUint32(o + 72, e.right, true);
    dv.setUint32(o + 76, e.child, true);
    dv.setUint32(o + 116, e.start, true);
    dv.setUint32(o + 120, e.size, true);
  }
  miniFat.forEach((v, i) => dv.setUint32(off(miniFatStart) + i * 4, v, true));
  for (let i = miniFat.length; i < miniFatSecs * (SS / 4); i++) dv.setUint32(off(miniFatStart) + i * 4, FREESECT, true);
  if (miniStream.length) file.set(miniStream, off(miniStreamStart));
  for (const e of bigStreams) file.set(e.node.data, off(e.start));
  return file;
}

function concat(chunks) {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

module.exports = { buildCfb, concat };
