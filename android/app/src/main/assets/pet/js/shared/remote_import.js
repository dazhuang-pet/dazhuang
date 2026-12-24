// 远程角色包（character.json 或 .zip/.deskboy）校验、抓取与安装公共工具
import { parseZipBlob, unwrapTopFolder, MAX_ZIP_BYTES, MAX_ENTRY_BYTES } from './zip.js';

const RESERVED_CHAR_IDS = new Set(['dazhuang', 'dazhuang_online', 'builtin', 'default', 'assets']);

function isLocalOrPrivateHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h === '0.0.0.0') return true;
  if (h.includes(':') && (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd'))) return true;
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function validateRemoteCharacterUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) throw new Error('请输入在线角色 URL（支持 character.json 或 .zip/.deskboy）');
  let parsed;
  try {
    parsed = new URL(clean);
  } catch (_) {
    throw new Error('URL 格式不正确，请以 https:// 或 http:// 开头');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 在线地址');
  }
  return parsed.href;
}

export function inspectRemoteCharacterUrl(rawUrl) {
  const url = validateRemoteCharacterUrl(rawUrl);
  const parsed = new URL(url);
  const isInsecure = parsed.protocol === 'http:';
  const isLocalOrPrivate = isLocalOrPrivateHost(parsed.hostname);
  const warnings = [];
  if (isInsecure) warnings.push('未加密 HTTP 连接');
  if (isLocalOrPrivate) warnings.push('本地回环或内网地址');
  return { url, isInsecure, isLocalOrPrivate, warnings };
}

export function normalizeRelAssetPath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (/^(https?:|data:|blob:)/i.test(trimmed)) return '';
  const norm = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('\0')) return '';
  const parts = norm.split('/').filter(Boolean);
  if (!parts.length || parts.some(p => p === '..' || p === '.')) return '';
  return parts.join('/');
}

function joinDirAndFile(dir, file) {
  const f = normalizeRelAssetPath(file);
  if (!f) return '';
  if (!dir) return f;
  const d = normalizeRelAssetPath(dir);
  if (!d) return f;
  if (f.startsWith(d + '/')) return f;
  return `${d}/${f}`;
}

export function collectCharacterAssetPaths(manifest) {
  const out = new Set();
  if (!manifest || typeof manifest !== 'object') return [];
  const add = p => {
    const clean = normalizeRelAssetPath(p);
    if (clean) out.add(clean);
  };
  const variants = Array.isArray(manifest.variants) ? manifest.variants : [];
  const variantDirs = variants
    .map(v => (v && typeof v.dir === 'string' ? normalizeRelAssetPath(v.dir) : ''))
    .filter(Boolean);

  if (manifest.avatar) add(manifest.avatar);

  const actions = Array.isArray(manifest.actions) ? manifest.actions : [];
  for (const act of actions) {
    if (!act || typeof act !== 'object') continue;
    const files = [];
    if (Array.isArray(act.frames)) {
      for (const f of act.frames) {
        if (f && f.file) files.push(f.file);
      }
    }
    if (act.blink && act.blink.closedFile) files.push(act.blink.closedFile);
    if (act.projectile && act.projectile.file) files.push(act.projectile.file);
    for (const file of files) {
      add(file);
      for (const dir of variantDirs) {
        add(joinDirAndFile(dir, file));
      }
    }
  }
  return Array.from(out);
}

export function isZipPayload(url, contentType, bytes) {
  const ct = String(contentType || '').toLowerCase();
  if (/\.(zip|deskboy)(\?|#|$)/i.test(String(url || ''))) return true;
  if (ct.includes('application/zip') || ct.includes('application/x-zip')) return true;
  if (bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)) {
    return true;
  }
  return false;
}

export function allocateSafeCharId(rawId, existingIds = new Set(), reservedIds = RESERVED_CHAR_IDS) {
  const existing = existingIds instanceof Set ? existingIds : new Set(existingIds || []);
  const reserved = reservedIds instanceof Set ? reservedIds : new Set(reservedIds || RESERVED_CHAR_IDS);
  let base = String(rawId || 'online_char').trim().toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base || reserved.has(base)) base = base ? `online_${base}` : 'online_char';
  let candidate = base;
  let n = 2;
  while (existing.has(candidate) || reserved.has(candidate)) {
    candidate = `${base}_${n++}`;
  }
  return candidate;
}

async function fetchWithLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

const REMOTE_FETCH_TIMEOUT_MS = 60000;
// 远程抓取必须有超时与大小上限：此前无 signal 时服务器挂起会让导入按钮
// 永久禁用，arrayBuffer 无上限时超大响应在 parseZipBlob 的 256MB 检查
// 之前就已整包进内存。content-length 可用时先拒，下载后再复核实际字节。
async function fetchBytesLimited(doFetch, url, maxBytes, label) {
  const signal = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout)
    ? AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS) : undefined;
  const resp = await doFetch(url, signal ? { signal } : undefined);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const declared = Number(resp.headers && resp.headers.get
    ? resp.headers.get('content-length') : NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`${label}过大（上限 ${Math.round(maxBytes / (1024 * 1024))}MB）`);
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  if (bytes.length > maxBytes) {
    throw new Error(`${label}过大（上限 ${Math.round(maxBytes / (1024 * 1024))}MB）`);
  }
  return { resp, bytes };
}

export async function fetchRemoteCharacterPackage(rawUrl, { onProgress, fetchImpl } = {}) {
  const cleanUrl = validateRemoteCharacterUrl(rawUrl);
  const doFetch = fetchImpl || fetch;
  if (typeof onProgress === 'function') onProgress('正在获取远程清单…');
  const { resp, bytes } = await fetchBytesLimited(doFetch, cleanUrl, MAX_ZIP_BYTES, '远程角色包');
  const contentType = resp.headers && resp.headers.get ? resp.headers.get('content-type') : '';

  if (isZipPayload(cleanUrl, contentType, bytes)) {
    if (typeof onProgress === 'function') onProgress('正在解析远程 ZIP…');
    const entries = await parseZipBlob(new Blob([bytes], { type: 'application/zip' }));
    const unwrapped = unwrapTopFolder(entries);
    const jsonEntry = unwrapped.find(e => e.path.toLowerCase() === 'character.json');
    if (!jsonEntry) throw new Error('远程 ZIP 中未找到 character.json');
    const text = new TextDecoder('utf-8').decode(jsonEntry.data);
    const manifest = JSON.parse(text);
    if (!manifest || !Array.isArray(manifest.actions) || !manifest.actions.length) {
      throw new Error('远程 ZIP 的 character.json 中缺少动作');
    }
    const rawFileMap = new Map();
    for (const e of unwrapped) {
      const rel = normalizeRelAssetPath(e.path);
      if (!rel || rel.toLowerCase() === 'character.json') continue;
      // STORE 条目 data 是整包的 subarray 视图，slice 拷贝避免持有整包缓冲
      rawFileMap.set(rel, e.data.slice());
    }
    return {
      mode: 'zip',
      manifest,
      rawFileMap,
      baseUrl: null,
      sourceUrl: cleanUrl,
      failedAssets: []
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch (_) {
    throw new Error('远程内容不是有效的 character.json 或 ZIP 角色包');
  }
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.actions) || !manifest.actions.length) {
    throw new Error('远程 character.json 中缺少动作');
  }

  const baseUrl = new URL('.', cleanUrl).href;
  const assetPaths = collectCharacterAssetPaths(manifest);
  const rawFileMap = new Map();
  const failedAssets = [];
  let done = 0;

  if (assetPaths.length) {
    await fetchWithLimit(assetPaths, 4, async rel => {
      const assetUrl = new URL(rel, baseUrl).href;
      try {
        try {
          const { bytes: buf } = await fetchBytesLimited(doFetch, assetUrl, MAX_ENTRY_BYTES, '远程素材');
          if (buf.length) rawFileMap.set(rel, buf);
        } catch (err) {
          // 404 是可选素材缺失（闭眼图等），不算失败；其余（超时/过大/HTTP）记录
          if (!/^HTTP 404$/.test(String(err && err.message ? err.message : err))) throw err;
        }
      } catch (err) {
        failedAssets.push(`${rel} (${err && err.message ? err.message : err})`);
      } finally {
        done++;
        if (typeof onProgress === 'function') {
          onProgress(`正在下载素材 ${done}/${assetPaths.length}…`);
        }
      }
    });
  }

  if (assetPaths.length && !rawFileMap.size) {
    throw new Error('未能下载到任何角色图片素材（请检查远程路径或 CORS/网络）');
  }

  return {
    mode: 'json',
    manifest,
    rawFileMap,
    baseUrl,
    sourceUrl: cleanUrl,
    failedAssets
  };
}

export async function installRemoteCharacterPackage(pkg, { bridge, existingIds = new Set(), reservedIds = RESERVED_CHAR_IDS, onProgress } = {}) {
  if (!pkg || !pkg.manifest) throw new Error('无效的远程角色包');
  if (!bridge || typeof bridge.saveCharacterManifest !== 'function' || typeof bridge.saveCharacterAsset !== 'function') {
    throw new Error('当前平台暂不支持在线直装，请先导出/下载 ZIP 后导入');
  }
  // 桌面走 Tauri save_character_asset，安卓走 PetBridge.saveCharacterAsset（base64 落盘）

  const charId = allocateSafeCharId(pkg.manifest.id || 'online_char', existingIds, reservedIds);
  const manifest = JSON.parse(JSON.stringify(pkg.manifest));
  manifest.id = charId;
  delete manifest.builtin;
  const charName = String(manifest.name || charId).trim() || charId;
  manifest.name = charName;

  const entries = pkg.rawFileMap instanceof Map ? Array.from(pkg.rawFileMap.entries()) : [];
  if (!entries.length) {
    throw new Error('远程角色包缺少可写入的图片素材，已取消保存');
  }

  for (let i = 0; i < entries.length; i++) {
    const [rel, rawBytes] = entries[i];
    const cleanRel = normalizeRelAssetPath(rel);
    if (!cleanRel || !rawBytes || !rawBytes.length) continue;
    if (typeof onProgress === 'function') onProgress(`正在写入素材 ${i + 1}/${entries.length}…`);
    await bridge.saveCharacterAsset(charId, cleanRel, rawBytes, false);
  }

  if (typeof onProgress === 'function') onProgress('正在注册角色清单…');
  await bridge.saveCharacterManifest(charId, manifest);

  const failedCount = Array.isArray(pkg.failedAssets) ? pkg.failedAssets.length : 0;
  return {
    id: charId,
    name: charName,
    manifest,
    assetCount: entries.length,
    failedAssets: pkg.failedAssets || [],
    notice: failedCount ? `有 ${failedCount} 个可选素材未能下载` : ''
  };
}
