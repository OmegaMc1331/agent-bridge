import { crc32, gzipSync } from "node:zlib";

const BLOCK = 512;

function octal(value, width) {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function tarHeader(entry, size) {
  const header = Buffer.alloc(BLOCK);
  const name = Buffer.from(entry.name);
  if (name.length > 100) {
    throw new Error(`tar entry name too long: ${entry.name}`);
  }
  const types = { file: "0", hardlink: "1", symlink: "2", dir: "5" };
  const mode = entry.mode ?? (entry.type === "dir" ? 0o755 : 0o644);
  name.copy(header, 0);
  header.write(octal(mode, 8), 100, "latin1");
  header.write(octal(1000, 8), 108, "latin1");
  header.write(octal(1000, 8), 116, "latin1");
  header.write(octal(size, 12), 124, "latin1");
  header.write(octal(1_764_547_200, 12), 136, "latin1");
  header.write("        ", 148, "latin1");
  header.write(types[entry.type], 156, "latin1");
  if (entry.target) {
    Buffer.from(entry.target).copy(header, 157);
  }
  header.write("ustar\0", 257, "latin1");
  header.write("00", 263, "latin1");
  header.write("runner", 265, "latin1");
  header.write("runner", 297, "latin1");
  let sum = 0;
  for (const byte of header) {
    sum += byte;
  }
  header.write(octal(sum, 7) + " ", 148, "latin1");
  return header;
}

export function tarGz(entries) {
  const parts = [];
  for (const entry of entries) {
    const data = entry.type === "file" ? Buffer.from(entry.data ?? "") : Buffer.alloc(0);
    parts.push(tarHeader(entry, data.length), data);
    const padding = (BLOCK - (data.length % BLOCK)) % BLOCK;
    parts.push(Buffer.alloc(padding));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts));
}

export function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data =
      entry.type === "dir"
        ? Buffer.alloc(0)
        : Buffer.from(entry.type === "symlink" ? entry.target : (entry.data ?? ""));
    const checksum = crc32(data);
    const mode =
      entry.type === "symlink" ? 0o120777 : entry.type === "dir" ? 0o40755 : (entry.mode ?? 0o100644);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x5b21, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5b21, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((mode << 16) | (entry.type === "dir" ? 0x10 : 0)) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
