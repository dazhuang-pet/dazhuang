// 浏览器零依赖 ZIP 解压工具（支持 STORE / DEFLATE，带路径遍历与流式容量安全上限）

export const MAX_ZIP_BYTES = 256 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 4096;
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

export async function inflateRawBytes(bytes, maxBytes = MAX_ENTRY_BYTES) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持 DecompressionStream，无法解压 DEFLATE ZIP');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writePromise = (async () => {
    try {
      await writer.write(bytes);
      await writer.close();
    } catch {
      try { await writer.abort(); } catch {}
    }
  })();

  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        throw new Error(`ZIP 解压内容超过上限（${Math.round(maxBytes / (1024 * 1024))}MB）`);
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
    await writePromise;
  }

  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function isUnsafeZipPath(rawName) {
  if (!rawName || rawName.includes('\0')) return true;
  if (rawName.startsWith('/') || rawName.startsWith('\\') || rawName.includes(':')) return true;
  const norm = rawName.replace(/\\/g, '/');
  if (norm.startsWith('/') || norm.includes('..')) return true;
  return false;
}

export async function parseZipBlob(blob) {
  if (blob.size > MAX_ZIP_BYTES) throw new Error('ZIP 文件过大（上限 256MB）');
  const buf = await blob.arrayBuffer();
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let eocd = -1;
  const minOff = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOff; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('无效的 ZIP 文件（未找到中央目录）');
  const totalEntries = view.getUint16(eocd + 10, true);
  if (totalEntries > MAX_ZIP_ENTRIES) throw new Error('ZIP 条目过多（上限 4096）');
  const cdOffset = view.getUint32(eocd + 16, true);
  if (cdOffset > bytes.length) throw new Error('ZIP 中央目录偏移越界');
  const utf8Dec = new TextDecoder('utf-8');
  const entries = [];
  const seenPaths = new Set();
  let totalOut = 0;
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > bytes.length) throw new Error('ZIP 中央目录损坏');
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const rawSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const lfhOff = view.getUint32(ptr + 42, true);
    if (ptr + 46 + nameLen + extraLen + commentLen > bytes.length) {
      throw new Error('ZIP 中央目录条目越界');
    }
    const rawName = utf8Dec.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    const name = rawName.replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || isUnsafeZipPath(rawName)) continue;
    const lowName = name.toLowerCase();
    if (seenPaths.has(lowName)) throw new Error('ZIP 含重复路径：' + name);
    seenPaths.add(lowName);
    if (rawSize > MAX_ENTRY_BYTES) throw new Error('ZIP 单文件过大：' + name);
    const remaining = MAX_TOTAL_BYTES - totalOut;
    if (remaining <= 0) throw new Error('ZIP 解压总量过大（上限 512MB）');
    const entryCap = Math.min(MAX_ENTRY_BYTES, remaining);
    if (lfhOff + 30 > bytes.length) continue;
    if (view.getUint32(lfhOff, true) !== 0x04034b50) continue;
    const lNameLen = view.getUint16(lfhOff + 26, true);
    const lExtraLen = view.getUint16(lfhOff + 28, true);
    const dataStart = lfhOff + 30 + lNameLen + lExtraLen;
    if (dataStart < lfhOff || dataStart + compSize > bytes.length) {
      throw new Error('ZIP 条目数据越界：' + name);
    }
    const compData = bytes.subarray(dataStart, dataStart + compSize);
    let rawData;
    if (method === 0) {
      if (compData.byteLength > entryCap) {
        throw new Error('ZIP 解压内容超出安全上限：' + name);
      }
      rawData = compData;
    } else if (method === 8) {
      rawData = await inflateRawBytes(compData, entryCap);
    } else {
      continue;
    }
    totalOut += rawData.byteLength;
    if (totalOut > MAX_TOTAL_BYTES) throw new Error('ZIP 解压总量过大（上限 512MB）');
    entries.push({ path: name, data: rawData });
  }
  return entries;
}

export function unwrapTopFolder(paths) {
  if (paths.some(p => p.path === 'character.json')) return paths;
  const tops = new Set(paths.map(p => p.path.split('/')[0]).filter(Boolean));
  if (tops.size === 1) {
    const prefix = Array.from(tops)[0] + '/';
    if (paths.every(p => p.path.startsWith(prefix))) {
      return paths.map(p => ({ ...p, path: p.path.slice(prefix.length) }));
    }
  }
  return paths;
}
