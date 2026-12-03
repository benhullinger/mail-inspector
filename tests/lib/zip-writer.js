'use strict';
/*
 * Minimal zip writer for test fixtures, using Node's zlib for compression so the
 * tests don't check the app's reader against its own writer.
 *
 * files: [{ name, data, method?: 0|8, nameBytes?: Uint8Array, utf8?: boolean, descriptor?: boolean }]
 */
const zlib = require('zlib');

function zip(files, { prefix } = {}) {
  const parts = [], central = [];
  let offset = prefix ? prefix.length : 0;
  if (prefix) parts.push(Buffer.from(prefix));
  for (const f of files) {
    const data = Buffer.from(f.data);
    const method = f.method == null ? 8 : f.method;
    const comp = method === 8 ? zlib.deflateRawSync(data, { level: 9 }) : data;
    const name = f.nameBytes ? Buffer.from(f.nameBytes) : Buffer.from(f.name, 'utf8');
    const flags = (f.utf8 === false ? 0 : 0x800) | (f.descriptor ? 0x08 : 0);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0x6000, 10); local.writeUInt16LE(0x5b21, 12);
    // With a data descriptor, the local header leaves CRC and sizes at zero.
    local.writeUInt32LE(f.descriptor ? 0 : crc, 14);
    local.writeUInt32LE(f.descriptor ? 0 : comp.length, 18);
    local.writeUInt32LE(f.descriptor ? 0 : data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, comp);
    let size = 30 + name.length + comp.length;
    if (f.descriptor) {
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); dd.writeUInt32LE(comp.length, 8); dd.writeUInt32LE(data.length, 12);
      parts.push(dd);
      size += 16;
    }
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(0x6000, 12); c.writeUInt16LE(0x5b21, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset - (prefix ? prefix.length : 0), 42);
    central.push(c, name);
    offset += size;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset - (prefix ? prefix.length : 0), 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

module.exports = { zip };
