// 角色助手：ZIP/文件夹/JSON 角色包导入与运行时代理规范化
import { normalizeManifest, inferLegacyRefSize } from '../character.js';
import { computeOpaqueBounds, computeAutoFit } from '../matting.js';
import { unwrapTopFolder } from '../shared/zip.js';
import { IMAGE_EXT_RE, allocateUniqueCharMeta, clamp, guessBindingSlot, readRawBytes, sanitizeId, setBlobMapUrl, setToast, splitFrameStem } from './state.js';
import { RUNTIME_PROXY_SIZE, RUNTIME_SAFE_PAD, STATIC_COMPRESSIBLE_EXT_RE, blobUrlFromBytes, canvasToRuntimeProxyBytes, ensurePngExt, ensureWebpExt, isAnimatedWebpBytes, transcodeBytesToWebp } from './media.js';

export function sanitizeImportedManifest(manifest, blobMap) {
  let repaired = false;
  delete manifest.builtin;

  const allPaths = [];
  const lowerPathMap = new Map();
  const baseNameMap = new Map();
  const seenCanon = new Set();
  for (const k of blobMap.keys()) {
    const low = k.toLowerCase();
    if (seenCanon.has(low)) continue;
    seenCanon.add(low);
    allPaths.push(k);
    lowerPathMap.set(low, k);
    const fname = k.split('/').pop().toLowerCase();
    if (!baseNameMap.has(fname)) baseNameMap.set(fname, k);
  }

  // 过滤不存在的 variants 目录（如从内置大壮导出的 character.json 带有 standard/summer 目录，但包内图片在根目录）
  let keptDirs = [];
  if (Array.isArray(manifest.variants)) {
    const kept = [];
    for (const v of manifest.variants) {
      if (!v || typeof v !== 'object') continue;
      const vDir = String(v.dir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const hasFiles = vDir
        ? allPaths.some(p => p.toLowerCase().startsWith(vDir.toLowerCase() + '/'))
        : allPaths.length > 0;
      if (hasFiles) {
        kept.push(v);
        keptDirs.push(vDir);
      } else {
        repaired = true;
      }
    }
    if (!kept.length) {
      kept.push({ id: 'default', name: '默认', dir: '' });
      keptDirs = [''];
      repaired = true;
    }
    manifest.variants = kept;
  }
  if (!keptDirs.length) keptDirs = [''];

  const resolveRelInMap = rawRel => {
    const clean = String(rawRel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean) return null;
    for (const vd of keptDirs) {
      const cand = vd ? `${vd}/${clean}` : clean;
      const actual = lowerPathMap.get(cand.toLowerCase());
      if (actual) return clean;
    }
    const exact = lowerPathMap.get(clean.toLowerCase());
    if (exact) return exact;
    const fname = clean.split('/').pop().toLowerCase();
    return baseNameMap.get(fname) || null;
  };

  let firstFrameRel = '';
  if (Array.isArray(manifest.actions)) {
    for (const act of manifest.actions) {
      if (!act) continue;
      if (Array.isArray(act.frames)) {
        for (const f of act.frames) {
          if (!f || !f.file) continue;
          const fixed = resolveRelInMap(f.file);
          if (fixed) {
            if (fixed !== f.file) { f.file = fixed; repaired = true; }
            if (!firstFrameRel) firstFrameRel = fixed;
          }
        }
      }
      if (act.blink && act.blink.closedFile) {
        const fixedClosed = resolveRelInMap(act.blink.closedFile);
        if (fixedClosed && fixedClosed !== act.blink.closedFile) {
          act.blink.closedFile = fixedClosed;
          repaired = true;
        }
      }
      if (act.projectile && act.projectile.file) {
        const fixedProj = resolveRelInMap(act.projectile.file);
        if (fixedProj && fixedProj !== act.projectile.file) {
          act.projectile.file = fixedProj;
          repaired = true;
        }
      }
      if (act.skinOverrides && typeof act.skinOverrides === 'object') {
        for (const ov of Object.values(act.skinOverrides)) {
          if (!ov || typeof ov !== 'object') continue;
          const fixRef = (obj, key) => {
            if (obj && typeof obj[key] === 'string' && obj[key].trim()) {
              const fixed = resolveRelInMap(obj[key].trim());
              if (fixed && fixed !== obj[key]) { obj[key] = fixed; repaired = true; }
            }
          };
          fixRef(ov, 'file');
          if (Array.isArray(ov.frames)) for (const ofr of ov.frames) fixRef(ofr, 'file');
          fixRef(ov.blink, 'closedFile');
          fixRef(ov.projectile, 'file');
        }
      }
    }
  }

  const avResolved = manifest.avatar ? resolveRelInMap(manifest.avatar) : null;
  if (!avResolved) {
    const nextAv = firstFrameRel || allPaths[0] || '';
    if (nextAv && manifest.avatar !== nextAv) {
      manifest.avatar = nextAv;
      repaired = true;
    }
  } else if (avResolved !== manifest.avatar) {
    manifest.avatar = avResolved;
    repaired = true;
  }

  return repaired;
}


export const MAX_IMPORT_IMAGE_SIDE = 8192;

export function isPackAlreadyProxyNormalized(manifestJson) {
  if (!manifestJson || !Array.isArray(manifestJson.actions) || !manifestJson.actions.length) return false;
  let frameCount = 0;
  for (const act of manifestJson.actions) {
    if (!act || !Array.isArray(act.frames)) continue;
    for (const f of act.frames) {
      if (!f || !f.file) continue;
      // GIF 帧不参与归一化（保留多帧动图），已归一化包含 GIF 时仍判定为已归一化，避免每次导入重复重采样其余帧
      if (/\.gif$/i.test(String(f.file))) continue;
      frameCount++;
      if (!f.noLegacyRef) return false;
      if (Number(f.proxySize) !== RUNTIME_PROXY_SIZE) return false;
      if (!/\.webp$/i.test(String(f.file))) return false;
    }
    if (act.skinOverrides && typeof act.skinOverrides === 'object') {
      for (const ov of Object.values(act.skinOverrides)) {
        if (!ov || typeof ov !== 'object') continue;
        const slots = [ov, ...(Array.isArray(ov.frames) ? ov.frames : [])];
        for (const slot of slots) {
          if (!slot || typeof slot.file !== 'string' || !slot.file.trim()) continue;
          if (/\.gif$/i.test(slot.file.trim())) continue;
          frameCount++;
          if (!slot.noLegacyRef) return false;
          if (Number(slot.proxySize) !== RUNTIME_PROXY_SIZE) return false;
          if (!/\.webp$/i.test(slot.file.trim())) return false;
        }
      }
    }
  }
  return frameCount > 0;
}

export async function decodeStaticFileToCanvas(rawItem, blobUrl) {
  const url = blobUrl || (rawItem instanceof Blob ? URL.createObjectURL(rawItem) : '');
  if (!url) return null;
  let img = null;
  try {
    img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image decode failed'));
      el.src = url;
    });
  } catch (_) {
    if (!blobUrl && rawItem instanceof Blob) URL.revokeObjectURL(url);
    return null;
  }
  const sw = img.naturalWidth || img.width || 0;
  const sh = img.naturalHeight || img.height || 0;
  if (sw <= 0 || sh <= 0) {
    if (!blobUrl && rawItem instanceof Blob) URL.revokeObjectURL(url);
    return null;
  }
  // 极端超大图（>8192px）安全降采样，防止 WebView2 解码/画布分配崩溃
  const preK = Math.max(sw, sh) > MAX_IMPORT_IMAGE_SIDE ? MAX_IMPORT_IMAGE_SIDE / Math.max(sw, sh) : 1;
  const dw = Math.max(1, Math.round(sw * preK));
  const dh = Math.max(1, Math.round(sh * preK));
  const c = document.createElement('canvas');
  c.width = dw;
  c.height = dh;
  const cx = c.getContext('2d', { willReadFrequently: true });
  cx.imageSmoothingEnabled = true;
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(img, 0, 0, sw, sh, 0, 0, dw, dh);
  if (!blobUrl && rawItem instanceof Blob) URL.revokeObjectURL(url);
  return { canvas: c, origW: sw, origH: sh, preK };
}

export function resolveImportVariantPaths(manifestJson, relFile) {
  const out = [];
  const clean = String(relFile || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean) return out;
  const vars = Array.isArray(manifestJson.variants) && manifestJson.variants.length
    ? manifestJson.variants : [{ id: 'default', dir: '' }];
  for (const v of vars) {
    const dir = String(v && v.dir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    out.push({ variantId: v.id, diskPath: dir ? `${dir}/${clean}` : clean });
  }
  return out;
}

// refSize 帧的 ax/ay/眼位/抓点标注在参考坐标系而非原图像素：
// 先按 iw/rw、ih/rh 换算到原图系，s 按 letterbox 系数 kRef=min(rw/iw,rh/ih) 换算为每原图像素的显示倍率。
// 与引擎 normalizeRefCanvas/inferLegacyRefSize 同口径（含按文件名推断的旧高清帧）。
export function frameRefConv(pose, dims) {
  const iw = Math.max(1, Number(dims && dims.origW) || 1);
  const ih = Math.max(1, Number(dims && dims.origH) || 1);
  const ref = pose ? inferLegacyRefSize(pose.file, iw, ih, pose, null) : null;
  if (!ref) return { cx: 1, cy: 1, kRef: 1 };
  return { cx: iw / ref[0], cy: ih / ref[1], kRef: Math.min(ref[0] / iw, ref[1] / ih) };
}

// skinOverrides 覆盖项未自带 refSize/noLegacyRef 时，其坐标与基础帧同坐标系，沿用基础帧换算
export function poseRefConv(pose, baseFrame, dims, baseConv) {
  if (pose && (Array.isArray(pose.refSize) || 'noLegacyRef' in pose)) {
    return frameRefConv({ ...pose, file: baseFrame && baseFrame.file }, dims);
  }
  // 基础帧在第三遍已被改写（refSize 删除/noLegacyRef 置位），回退换算必须用改写前保存的 baseConv
  return baseConv || frameRefConv(baseFrame, dims);
}

export function remapPixelBoxWithMeta(box, meta, conv) {
  if (!Array.isArray(box) || box.length < 4 || !meta) return box;
  const cx = conv ? conv.cx : 1;
  const cy = conv ? conv.cy : 1;
  const x0 = Number(box[0]) * cx * meta.k + meta.tx;
  const y0 = Number(box[1]) * cy * meta.k + meta.ty;
  const x1 = Number(box[2]) * cx * meta.k + meta.tx;
  const y1 = Number(box[3]) * cy * meta.k + meta.ty;
  const out = [
    Math.round(clamp(Math.min(x0, x1), 0, RUNTIME_PROXY_SIZE)),
    Math.round(clamp(Math.min(y0, y1), 0, RUNTIME_PROXY_SIZE)),
    Math.round(clamp(Math.max(x0, x1), 0, RUNTIME_PROXY_SIZE)),
    Math.round(clamp(Math.max(y0, y1), 0, RUNTIME_PROXY_SIZE))
  ];
  const hasDeg = box.length >= 5 && Number.isFinite(Number(box[4]));
  const grp = box.length >= 6 && Number.isFinite(Number(box[5])) ? Math.max(0, Math.min(3, Math.round(Number(box[5])))) : 0;
  if (grp > 0) out.push(hasDeg ? Number(box[4]) : 0, grp);
  else if (hasDeg) out.push(Number(box[4]));
  return out;
}

export function remapNormBoxWithMeta(box, meta) {
  if (!Array.isArray(box) || box.length < 4 || !meta) return box;
  const sw = Math.max(1, meta.origW);
  const sh = Math.max(1, meta.origH);
  const c = Math.max(1, RUNTIME_PROXY_SIZE);
  const x0 = clamp(((Number(box[0]) || 0) * sw * meta.k + meta.tx) / c, 0, 1);
  const y0 = clamp(((Number(box[1]) || 0) * sh * meta.k + meta.ty) / c, 0, 1);
  const x1 = clamp(((Number(box[2]) || 0) * sw * meta.k + meta.tx) / c, 0, 1);
  const y1 = clamp(((Number(box[3]) || 0) * sh * meta.k + meta.ty) / c, 0, 1);
  const r = v => Math.round(v * 1000) / 1000;
  const out = [r(Math.min(x0, x1)), r(Math.min(y0, y1)), r(Math.max(x0, x1)), r(Math.max(y0, y1))];
  if (out[2] - out[0] < 0.01) out[2] = clamp(r(out[0] + 0.01), 0, 1);
  if (out[3] - out[1] < 0.01) out[3] = clamp(r(out[1] + 0.01), 0, 1);
  return out;
}

export function remapMicroMotionWithMeta(mm, meta) {
  if (!mm || typeof mm !== 'object' || !meta) return;
  if (Array.isArray(mm.box) && mm.box.length >= 4) {
    mm.box = remapNormBoxWithMeta(mm.box, meta);
  }
  if (Array.isArray(mm.regions)) {
    for (const reg of mm.regions) {
      if (reg && Array.isArray(reg.box) && reg.box.length >= 4) {
        reg.box = remapNormBoxWithMeta(reg.box, meta);
      }
    }
  }
}

// 将导入包中未参与 768×768 动作帧归一化的静态图片（独立头像、投掷物及其他附带图片）统一压缩为 WebP
export async function compressRemainingStaticAssetsToWebp(manifestJson, blobMap, rawFileMap, skipDiskPaths = new Set()) {
  if (!(rawFileMap instanceof Map) || !rawFileMap.size) return { count: 0, fallbackPng: 0 };
  const skipLower = new Set(Array.from(skipDiskPaths, s => String(s || '').toLowerCase()));
  const convertedByDiskLower = new Map();
  let count = 0;
  let fallbackPng = 0;

  for (const [dp, rawItem] of Array.from(rawFileMap.entries())) {
    if (!dp || /\.gif$/i.test(dp) || !STATIC_COMPRESSIBLE_EXT_RE.test(dp)) continue;
    if (skipLower.has(dp.toLowerCase())) continue;
    const rawBytes = await readRawBytes(rawItem);
    if (!rawBytes || !rawBytes.length) continue;
    if (isAnimatedWebpBytes(rawBytes)) continue;
    const res = await transcodeBytesToWebp(rawBytes, { maxSide: RUNTIME_PROXY_SIZE });
    if (!res) continue;
    if (res.ext !== 'webp') {
      fallbackPng++;
      continue;
    }
    const nextDisk = ensureWebpExt(dp);
    if (!res.transcoded && nextDisk === dp) continue;
    const nextUrl = blobUrlFromBytes(res.bytes, res.mime);
    const oldUrl = blobMap.get(dp) || blobMap.get(dp.toLowerCase());
    if (oldUrl && oldUrl !== nextUrl && oldUrl.startsWith('blob:')) {
      try { URL.revokeObjectURL(oldUrl); } catch (_) {}
    }
    if (nextDisk !== dp) {
      rawFileMap.delete(dp);
      blobMap.delete(dp);
      blobMap.delete(dp.toLowerCase());
    }
    rawFileMap.set(nextDisk, res.bytes);
    setBlobMapUrl(blobMap, [nextDisk, nextDisk.toLowerCase()], nextUrl);
    convertedByDiskLower.set(dp.toLowerCase(), nextDisk);
    count++;
  }

  if (convertedByDiskLower.size && manifestJson && typeof manifestJson === 'object') {
    const remapExtraRel = (relFile) => {
      if (!relFile) return relFile;
      const direct = String(relFile).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      if (convertedByDiskLower.has(direct)) return ensureWebpExt(relFile);
      for (const vp of resolveImportVariantPaths(manifestJson, relFile)) {
        if (convertedByDiskLower.has(vp.diskPath.toLowerCase())) return ensureWebpExt(relFile);
      }
      return relFile;
    };
    if (manifestJson.avatar) manifestJson.avatar = remapExtraRel(manifestJson.avatar);
    if (Array.isArray(manifestJson.variants)) {
      for (const v of manifestJson.variants) {
        if (v && v.avatar) v.avatar = remapExtraRel(v.avatar);
      }
    }
    if (Array.isArray(manifestJson.actions)) {
      for (const act of manifestJson.actions) {
        if (!act) continue;
        if (act.projectile && act.projectile.file) act.projectile.file = remapExtraRel(act.projectile.file);
        if (act.skinOverrides && typeof act.skinOverrides === 'object') {
          for (const ov of Object.values(act.skinOverrides)) {
            if (ov && ov.projectile && ov.projectile.file) ov.projectile.file = remapExtraRel(ov.projectile.file);
          }
        }
      }
    }
  }
  return { count, fallbackPng };
}

export async function normalizeImportedPack(manifestJson, blobMap, rawFileMap) {
  if (isPackAlreadyProxyNormalized(manifestJson)) {
    const extra = await compressRemainingStaticAssetsToWebp(manifestJson, blobMap, rawFileMap);
    const notice = extra.count > 0 ? `已将包内其余 ${extra.count} 张静态素材压缩为 WebP` : '';
    return { skipped: extra.count === 0, count: extra.count, fallbackPng: extra.fallbackPng, notice };
  }
  const actions = Array.isArray(manifestJson.actions) ? manifestJson.actions : [];
  if (!actions.length) return { skipped: true, count: 0, fallbackPng: 0, notice: '' };

  // 收集角色动作帧与闭眼帧的磁盘路径（跳过 GIF 以免压扁多帧动图）
  const diskToEntries = new Map();
  const addPathRef = (relFile) => {
    if (!relFile || /\.gif$/i.test(String(relFile))) return;
    for (const vp of resolveImportVariantPaths(manifestJson, relFile)) {
      const p = vp.diskPath;
      const foundKey = rawFileMap.has(p) ? p
        : (Array.from(rawFileMap.keys()).find(k => k.toLowerCase() === p.toLowerCase()) || '');
      if (foundKey && !diskToEntries.has(foundKey)) diskToEntries.set(foundKey, null);
    }
  };
  for (const act of actions) {
    if (!act) continue;
    if (Array.isArray(act.frames)) {
      for (const f of act.frames) if (f && f.file) addPathRef(f.file);
    }
    if (act.blink && act.blink.closedFile) addPathRef(act.blink.closedFile);
    if (act.skinOverrides && typeof act.skinOverrides === 'object') {
      for (const ov of Object.values(act.skinOverrides)) {
        if (!ov || typeof ov !== 'object') continue;
        if (typeof ov.file === 'string' && ov.file.trim()) addPathRef(ov.file.trim());
        if (Array.isArray(ov.frames)) {
          for (const ofr of ov.frames) {
            if (ofr && typeof ofr.file === 'string' && ofr.file.trim()) addPathRef(ofr.file.trim());
          }
        }
        if (ov.blink && ov.blink.closedFile) addPathRef(ov.blink.closedFile);
      }
    }
  }
  if (!diskToEntries.size) return { skipped: true, count: 0, fallbackPng: 0, notice: '' };

  const totalFound = diskToEntries.size;
  if (totalFound >= 12) setToast(`正在归一化导入素材（${totalFound} 张 → 768×768 WebP 代理）…`);

  // 第一遍：解码并计算透明包围盒与虚拟统一画布尺寸。
  // 只保留包围盒/尺寸/自动适配值并立即释放画布，第二遍再逐张解码，
  // 避免整包高清素材的解码画布同时驻留内存把 WebView 撑爆。
  const decodedMap = new Map();
  let allSameSize = true;
  let firstSizeKey = '';
  for (const diskPath of diskToEntries.keys()) {
    const rawItem = rawFileMap.get(diskPath);
    const rawBytesCheck = await readRawBytes(rawItem);
    if (rawBytesCheck && isAnimatedWebpBytes(rawBytesCheck)) continue;
    const existingUrl = blobMap.get(diskPath) || blobMap.get(diskPath.toLowerCase()) || '';
    const dec = await decodeStaticFileToCanvas(rawItem, existingUrl);
    if (!dec) continue;
    let ob = null;
    let fit = null;
    try {
      ob = computeOpaqueBounds(dec.canvas);
      fit = computeAutoFit(dec.canvas, manifestJson.canvas || {});
    } catch (_) { ob = null; }
    const decW = dec.canvas.width;
    const decH = dec.canvas.height;
    dec.canvas.width = 0;
    dec.canvas.height = 0;
    if (!ob || ob.empty) continue;
    const szKey = `${dec.origW}x${dec.origH}`;
    if (!firstSizeKey) firstSizeKey = szKey;
    else if (firstSizeKey !== szKey) allSameSize = false;
    const pre = dec.preK || 1;
    decodedMap.set(diskPath, {
      origW: dec.origW,
      origH: dec.origH,
      preK: dec.preK,
      ob,
      // 自动适配值换算回原图像素系：锚点除以预缩放系数，s 乘预缩放系数
      fitAx: fit ? fit.ax / pre : dec.origW * 0.5,
      fitAy: fit ? fit.ay / pre : dec.origH * 0.85,
      fitS: fit ? fit.s * pre : 1,
      // 引擎无 s 时的自动倍率分支：超大/极小图用自动适配 s，普通图用 1.0。
      // 归一化后图尺寸变了分支可能翻转（小图被放大显示），记录原分支以便写入等效显式 s。
      autoUseFit: (() => {
        const cw = Math.max(64, Number(manifestJson.canvas && manifestJson.canvas.width) || 600);
        const ch = Math.max(64, Number(manifestJson.canvas && manifestJson.canvas.height) || 600);
        return decW > cw * 0.92 || decH > ch * 0.92 || (ob.w < cw * 0.22 && ob.h < ch * 0.22);
      })()
    });
  }
  if (!decodedMap.size) return { skipped: true, count: 0, fallbackPng: 0, notice: '' };

  // 记录每个磁盘路径的参考锚点/缩放：同分辨率直接按联合包围盒；混合分辨率按相对虚拟画布高度统一对齐。
  // 锚点/s 一律换算到原图像素系（refSize 帧先除参考系），缺失时用自动适配值而非臆造中心点。
  const refPoseByDisk = new Map();
  const diskKeyOf = (relFile) => {
    for (const vp of resolveImportVariantPaths(manifestJson, relFile)) {
      if (decodedMap.has(vp.diskPath)) return vp.diskPath;
      const hit = Array.from(decodedMap.keys()).find(k => k.toLowerCase() === vp.diskPath.toLowerCase());
      if (hit) return hit;
    }
    return '';
  };
  for (const act of actions) {
    if (!act || !Array.isArray(act.frames)) continue;
    for (const f of act.frames) {
      if (!f || !f.file) continue;
      for (const vp of resolveImportVariantPaths(manifestJson, f.file)) {
        const dp = decodedMap.has(vp.diskPath) ? vp.diskPath
          : (Array.from(decodedMap.keys()).find(k => k.toLowerCase() === vp.diskPath.toLowerCase()) || '');
        if (!dp || refPoseByDisk.has(dp)) continue;
        const d = decodedMap.get(dp);
        const conv = frameRefConv(f, d);
        const s0 = Number.isFinite(Number(f.s)) && Number(f.s) > 0 ? Number(f.s) * conv.kRef : d.fitS;
        const ax0 = Number.isFinite(Number(f.ax)) ? Number(f.ax) * conv.cx : d.fitAx;
        const ay0 = Number.isFinite(Number(f.ay)) ? Number(f.ay) * conv.cy : d.fitAy;
        refPoseByDisk.set(dp, { s: s0, ax: ax0, ay: ay0 });
      }
    }
  }
  // 皮肤专属帧文件同样记录参考姿态（坐标取覆盖项、缺失回落基础帧）
  for (const act of actions) {
    if (!act || !Array.isArray(act.frames) || !act.skinOverrides) continue;
    for (const ov of Object.values(act.skinOverrides)) {
      if (!ov || typeof ov !== 'object') continue;
      const slots = [{ slot: ov, base: act.frames[0] },
        ...(Array.isArray(ov.frames) ? ov.frames.map((slot, i) => ({ slot, base: act.frames[i] })) : [])];
      for (const { slot, base } of slots) {
        if (!slot || typeof slot.file !== 'string' || !slot.file.trim() || !base) continue;
        for (const vp of resolveImportVariantPaths(manifestJson, slot.file.trim())) {
          const dp = decodedMap.has(vp.diskPath) ? vp.diskPath
            : (Array.from(decodedMap.keys()).find(k => k.toLowerCase() === vp.diskPath.toLowerCase()) || '');
          if (!dp || refPoseByDisk.has(dp)) continue;
          const d = decodedMap.get(dp);
          const pose = { ...base, ...slot };
          const conv = frameRefConv(pose, d);
          refPoseByDisk.set(dp, {
            s: Number.isFinite(Number(pose.s)) && Number(pose.s) > 0 ? Number(pose.s) * conv.kRef : d.fitS,
            ax: Number.isFinite(Number(pose.ax)) ? Number(pose.ax) * conv.cx : d.fitAx,
            ay: Number.isFinite(Number(pose.ay)) ? Number(pose.ay) * conv.cy : d.fitAy
          });
        }
      }
    }
  }
  // 闭眼帧继承所属动作首帧的对齐姿态（按尺寸比例缩放），保证闭眼图与睁眼图同位置同大小，
  // 不能用自身自动适配值，否则混合分辨率包里眨眼瞬间跳位。
  for (const act of actions) {
    if (!act || !Array.isArray(act.frames) || !act.frames[0] || !act.frames[0].file) continue;
    const openDp = diskKeyOf(act.frames[0].file);
    const openRp = openDp ? refPoseByDisk.get(openDp) : null;
    const openD = openDp ? decodedMap.get(openDp) : null;
    if (!openRp || !openD) continue;
    const closedRels = [];
    if (act.blink && act.blink.closedFile) closedRels.push(act.blink.closedFile);
    if (act.skinOverrides && typeof act.skinOverrides === 'object') {
      for (const ov of Object.values(act.skinOverrides)) {
        if (ov && ov.blink && ov.blink.closedFile) closedRels.push(ov.blink.closedFile);
      }
    }
    for (const rel of closedRels) {
      for (const vp of resolveImportVariantPaths(manifestJson, rel)) {
        const dp = decodedMap.has(vp.diskPath) ? vp.diskPath
          : (Array.from(decodedMap.keys()).find(k => k.toLowerCase() === vp.diskPath.toLowerCase()) || '');
        if (!dp || refPoseByDisk.has(dp)) continue;
        const d = decodedMap.get(dp);
        refPoseByDisk.set(dp, {
          s: openRp.s * (openD.origW / Math.max(1, d.origW)),
          ax: openRp.ax * (d.origW / Math.max(1, openD.origW)),
          ay: openRp.ay * (d.origH / Math.max(1, openD.origH))
        });
      }
    }
  }

  let ux0 = Infinity, uy0 = Infinity, ux1 = -Infinity, uy1 = -Infinity;
  for (const [dp, d] of decodedMap.entries()) {
    const pre = d.preK || 1;
    const bx0 = d.ob.minX / pre;
    const by0 = d.ob.minY / pre;
    const bx1 = (d.ob.maxX + 1) / pre;
    const by1 = (d.ob.maxY + 1) / pre;
    if (allSameSize) {
      ux0 = Math.min(ux0, bx0);
      uy0 = Math.min(uy0, by0);
      ux1 = Math.max(ux1, bx1);
      uy1 = Math.max(uy1, by1);
    } else {
      const rp = refPoseByDisk.get(dp) || { s: d.fitS, ax: d.fitAx, ay: d.fitAy };
      ux0 = Math.min(ux0, (bx0 - rp.ax) * rp.s);
      uy0 = Math.min(uy0, (by0 - rp.ay) * rp.s);
      ux1 = Math.max(ux1, (bx1 - rp.ax) * rp.s);
      uy1 = Math.max(uy1, (by1 - rp.ay) * rp.s);
    }
  }
  const uw = Math.max(1, ux1 - ux0);
  const uh = Math.max(1, uy1 - uy0);
  const inner = Math.max(1, RUNTIME_PROXY_SIZE - RUNTIME_SAFE_PAD * 2);
  const globalK = Math.min(inner / uw, inner / uh);
  const dwUnion = uw * globalK;
  const dhUnion = uh * globalK;
  const oxUnion = Math.round((RUNTIME_PROXY_SIZE - dwUnion) * 0.5);
  const oyUnion = Math.round((RUNTIME_PROXY_SIZE - dhUnion) * 0.5);

  // 第二遍：逐张重新解码，输出 768x768 WebP 代理（带 8px 安全透明留白）并记录精确仿射变换
  const metaByDisk = new Map();
  const newPathByOldDisk = new Map();
  let count = 0;
  let fallbackPng = 0;
  for (const [dp, d] of decodedMap.entries()) {
    const pre = d.preK || 1;
    let k, tx, ty;
    if (allSameSize) {
      k = globalK;
      tx = oxUnion - ux0 * k;
      ty = oyUnion - uy0 * k;
    } else {
      const rp = refPoseByDisk.get(dp) || { s: d.fitS, ax: d.fitAx, ay: d.fitAy };
      k = rp.s * globalK;
      tx = oxUnion - (ux0 + rp.ax * rp.s) * globalK;
      ty = oyUnion - (uy0 + rp.ay * rp.s) * globalK;
    }
    const bx0 = d.ob.minX / pre;
    const by0 = d.ob.minY / pre;
    const bx1 = (d.ob.maxX + 1) / pre;
    const by1 = (d.ob.maxY + 1) / pre;
    const dstX = Math.max(RUNTIME_SAFE_PAD, Math.min(RUNTIME_PROXY_SIZE - RUNTIME_SAFE_PAD - 1, Math.round(bx0 * k + tx)));
    const dstY = Math.max(RUNTIME_SAFE_PAD, Math.min(RUNTIME_PROXY_SIZE - RUNTIME_SAFE_PAD - 1, Math.round(by0 * k + ty)));
    const dstW = Math.max(1, Math.min(RUNTIME_PROXY_SIZE - RUNTIME_SAFE_PAD - dstX, Math.round((bx1 - bx0) * k)));
    const dstH = Math.max(1, Math.min(RUNTIME_PROXY_SIZE - RUNTIME_SAFE_PAD - dstY, Math.round((by1 - by0) * k)));
    const rawItem2 = rawFileMap.get(dp);
    const existingUrl2 = blobMap.get(dp) || blobMap.get(dp.toLowerCase()) || '';
    const dec2 = await decodeStaticFileToCanvas(rawItem2, existingUrl2);
    if (!dec2) continue;
    const out = document.createElement('canvas');
    out.width = RUNTIME_PROXY_SIZE;
    out.height = RUNTIME_PROXY_SIZE;
    const octx = out.getContext('2d');
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(
      dec2.canvas,
      d.ob.minX, d.ob.minY, d.ob.w, d.ob.h,
      dstX, dstY, dstW, dstH
    );
    dec2.canvas.width = 0;
    dec2.canvas.height = 0;
    const proxy = await canvasToRuntimeProxyBytes(out);
    if (proxy.ext !== 'webp') fallbackPng++;
    const nextDisk = proxy.ext === 'webp' ? ensureWebpExt(dp) : ensurePngExt(dp);
    const nextUrl = blobUrlFromBytes(proxy.bytes, proxy.mime);
    const oldUrl = blobMap.get(dp) || blobMap.get(dp.toLowerCase());
    if (oldUrl && oldUrl !== nextUrl && oldUrl.startsWith('blob:')) {
      try { URL.revokeObjectURL(oldUrl); } catch (_) {}
    }
    if (nextDisk !== dp) {
      rawFileMap.delete(dp);
      blobMap.delete(dp);
      blobMap.delete(dp.toLowerCase());
    }
    rawFileMap.set(nextDisk, proxy.bytes);
    setBlobMapUrl(blobMap, [nextDisk, nextDisk.toLowerCase()], nextUrl);
    metaByDisk.set(dp, { k, tx, ty, origW: d.origW, origH: d.origH, ext: proxy.ext, fitS: d.fitS, autoUseFit: d.autoUseFit });
    newPathByOldDisk.set(dp, nextDisk);
    count++;
  }

  const findMeta = (relFile) => {
    // 头像等路径可能已带变体目录前缀，先按原样直查再按变体目录拼查
    const direct = String(relFile || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (direct && metaByDisk.has(direct)) return metaByDisk.get(direct);
    if (direct) {
      const lowDirect = direct.toLowerCase();
      for (const [k, v] of metaByDisk.entries()) {
        if (k.toLowerCase() === lowDirect) return v;
      }
    }
    for (const vp of resolveImportVariantPaths(manifestJson, relFile)) {
      if (metaByDisk.has(vp.diskPath)) return metaByDisk.get(vp.diskPath);
      const low = vp.diskPath.toLowerCase();
      for (const [k, v] of metaByDisk.entries()) {
        if (k.toLowerCase() === low) return v;
      }
    }
    return null;
  };
  const remapRelPath = (relFile, meta) => {
    if (!relFile || !meta) return relFile;
    return meta.ext === 'webp' ? ensureWebpExt(relFile) : ensurePngExt(relFile);
  };

  // 第三遍：同步重投影全部依赖坐标（ax/ay/s/eyeFixed/grabPoint/microMotion/skinOverrides）
  for (const act of actions) {
    if (!act || !Array.isArray(act.frames)) continue;
    let firstMeta = null;
    const frameMetas = [];
    const frameConvs = [];
    for (let i = 0; i < act.frames.length; i++) {
      const f = act.frames[i];
      if (!f || !f.file) { frameMetas.push(null); frameConvs.push(null); continue; }
      const meta = findMeta(f.file);
      frameMetas.push(meta);
      if (!meta) { frameConvs.push(null); continue; }
      if (i === 0) firstMeta = meta;
      const conv = frameRefConv(f, meta);
      frameConvs.push(conv);
      // 缺失锚点保持缺失：引擎会按新图包围盒自动适配，臆造中心点反而改变落座位置
      if (Number.isFinite(Number(f.ax))) f.ax = Math.round(Number(f.ax) * conv.cx * meta.k + meta.tx);
      if (Number.isFinite(Number(f.ay))) f.ay = Math.round(Number(f.ay) * conv.cy * meta.k + meta.ty);
      if (Number.isFinite(Number(f.s)) && Number(f.s) > 0 && meta.k > 0) {
        f.s = Math.round((Number(f.s) * conv.kRef / meta.k) * 10000) / 10000;
      } else if (meta.k > 0) {
        // 无 s 帧写入归一化前的等效自动倍率，保持原显示大小不被 768 画布放大/缩小
        const autoS = meta.autoUseFit ? meta.fitS : conv.kRef;
        f.s = Math.round((autoS / meta.k) * 10000) / 10000;
      }
      delete f.refSize;
      f.noLegacyRef = true;
      f.proxySize = RUNTIME_PROXY_SIZE;
      f.file = remapRelPath(f.file, meta);
    }
    const firstConv = frameConvs[0] || { cx: 1, cy: 1, kRef: 1 };
    if (firstMeta && act.grabPoint && Number.isFinite(Number(act.grabPoint.x)) && Number.isFinite(Number(act.grabPoint.y))) {
      act.grabPoint = {
        x: Math.round(clamp(Number(act.grabPoint.x) * firstConv.cx * firstMeta.k + firstMeta.tx, 0, RUNTIME_PROXY_SIZE)),
        y: Math.round(clamp(Number(act.grabPoint.y) * firstConv.cy * firstMeta.k + firstMeta.ty, 0, RUNTIME_PROXY_SIZE))
      };
    }
    if (act.projectile && act.projectile.file) {
      const pm = findMeta(act.projectile.file);
      if (pm) act.projectile.file = remapRelPath(act.projectile.file, pm);
    }
    if (act.blink && typeof act.blink === 'object') {
      if (act.blink.closedFile) {
        const cm = findMeta(act.blink.closedFile);
        if (cm) act.blink.closedFile = remapRelPath(act.blink.closedFile, cm);
      }
      if (firstMeta && Array.isArray(act.blink.eyeFixed)) {
        act.blink.eyeFixed = act.blink.eyeFixed.map(b => remapPixelBoxWithMeta(b, firstMeta, firstConv));
      }
      if (Array.isArray(act.blink.eyeFixedList)) {
        act.blink.eyeFixedList = act.blink.eyeFixedList.map((list, i) => {
          const fm = frameMetas[i] || firstMeta;
          const fc = frameConvs[i] || firstConv;
          return Array.isArray(list) && fm ? list.map(b => remapPixelBoxWithMeta(b, fm, fc)) : list;
        });
      }
    }
    if (firstMeta && act.effects && act.effects.microMotion) {
      remapMicroMotionWithMeta(act.effects.microMotion, firstMeta);
    }
    if (act.skinOverrides && typeof act.skinOverrides === 'object') {
      for (const ov of Object.values(act.skinOverrides)) {
        if (!ov || typeof ov !== 'object') continue;
        const ovOwnMeta = (typeof ov.file === 'string' && ov.file.trim()) ? findMeta(ov.file.trim()) : null;
        const ovMeta = ovOwnMeta || firstMeta;
        if (ovMeta) {
          const ovConv = poseRefConv(ov, act.frames[0], ovMeta, ovOwnMeta ? null : firstConv);
          if (Number.isFinite(Number(ov.ax))) ov.ax = Math.round(Number(ov.ax) * ovConv.cx * ovMeta.k + ovMeta.tx);
          if (Number.isFinite(Number(ov.ay))) ov.ay = Math.round(Number(ov.ay) * ovConv.cy * ovMeta.k + ovMeta.ty);
          if (Number.isFinite(Number(ov.s)) && Number(ov.s) > 0 && ovMeta.k > 0) {
            ov.s = Math.round((Number(ov.s) * ovConv.kRef / ovMeta.k) * 10000) / 10000;
          }
          if (ov.grabPoint && Number.isFinite(Number(ov.grabPoint.x)) && Number.isFinite(Number(ov.grabPoint.y))) {
            ov.grabPoint = {
              x: Math.round(clamp(Number(ov.grabPoint.x) * ovConv.cx * ovMeta.k + ovMeta.tx, 0, RUNTIME_PROXY_SIZE)),
              y: Math.round(clamp(Number(ov.grabPoint.y) * ovConv.cy * ovMeta.k + ovMeta.ty, 0, RUNTIME_PROXY_SIZE))
            };
          }
          if (ov.microMotion) remapMicroMotionWithMeta(ov.microMotion, ovMeta);
          if (ovOwnMeta) {
            ov.file = remapRelPath(ov.file.trim(), ovOwnMeta);
            delete ov.refSize;
            ov.noLegacyRef = true;
            ov.proxySize = RUNTIME_PROXY_SIZE;
          } else if (Array.isArray(ov.refSize) || 'noLegacyRef' in ov) {
            delete ov.refSize;
            ov.noLegacyRef = true;
          }
        }
        if (ov.projectile && ov.projectile.file) {
          const pm = findMeta(ov.projectile.file);
          if (pm) ov.projectile.file = remapRelPath(ov.projectile.file, pm);
        }
        if (ov.blink && typeof ov.blink === 'object') {
          if (ov.blink.closedFile) {
            const cm = findMeta(ov.blink.closedFile);
            if (cm) ov.blink.closedFile = remapRelPath(ov.blink.closedFile, cm);
          }
          const ovBlinkMeta = ovMeta || firstMeta;
          const ovBlinkConv = ovBlinkMeta ? poseRefConv(ov, act.frames[0], ovBlinkMeta, ovBlinkMeta === firstMeta ? firstConv : null) : firstConv;
          if (ovBlinkMeta && Array.isArray(ov.blink.eyeFixed)) {
            ov.blink.eyeFixed = ov.blink.eyeFixed.map(b => remapPixelBoxWithMeta(b, ovBlinkMeta, ovBlinkConv));
          }
          if (Array.isArray(ov.blink.eyeFixedList)) {
            ov.blink.eyeFixedList = ov.blink.eyeFixedList.map((list, i) => {
              const foSlot = i === 0 ? ov : (Array.isArray(ov.frames) ? ov.frames[i] : null);
              const ownFm = i === 0 ? (ovOwnMeta || null)
                : ((foSlot && typeof foSlot.file === 'string' && foSlot.file.trim())
                  ? findMeta(foSlot.file.trim()) : null);
              const fm = ownFm || frameMetas[i] || firstMeta;
              const fc = fm ? poseRefConv(foSlot || ov, act.frames[i] || act.frames[0], fm, ownFm ? null : (frameConvs[i] || firstConv)) : firstConv;
              return Array.isArray(list) && fm ? list.map(b => remapPixelBoxWithMeta(b, fm, fc)) : list;
            });
          }
        }
        if (Array.isArray(ov.frames)) {
          for (let i = 0; i < ov.frames.length; i++) {
            const fo = ov.frames[i];
            if (!fo) continue;
            const ownFm = (typeof fo.file === 'string' && fo.file.trim()) ? findMeta(fo.file.trim()) : null;
            const fm = ownFm || frameMetas[i];
            if (!fm) continue;
            const foConv = poseRefConv(fo, act.frames[i], fm, ownFm ? null : frameConvs[i]);
            if (Number.isFinite(Number(fo.ax))) fo.ax = Math.round(Number(fo.ax) * foConv.cx * fm.k + fm.tx);
            if (Number.isFinite(Number(fo.ay))) fo.ay = Math.round(Number(fo.ay) * foConv.cy * fm.k + fm.ty);
            if (Number.isFinite(Number(fo.s)) && Number(fo.s) > 0 && fm.k > 0) {
              fo.s = Math.round((Number(fo.s) * foConv.kRef / fm.k) * 10000) / 10000;
            }
            if (ownFm) {
              fo.file = remapRelPath(fo.file.trim(), ownFm);
              delete fo.refSize;
              fo.noLegacyRef = true;
              fo.proxySize = RUNTIME_PROXY_SIZE;
            } else if (Array.isArray(fo.refSize) || 'noLegacyRef' in fo) {
              delete fo.refSize;
              fo.noLegacyRef = true;
              fo.proxySize = RUNTIME_PROXY_SIZE;
            }
          }
        }
      }
    }
  }
  if (manifestJson.avatar) {
    const am = findMeta(manifestJson.avatar);
    if (am) manifestJson.avatar = remapRelPath(manifestJson.avatar, am);
  }
  if (Array.isArray(manifestJson.variants)) {
    for (const v of manifestJson.variants) {
      if (v && v.avatar) {
        const vm = findMeta(v.avatar);
        if (vm) v.avatar = remapRelPath(v.avatar, vm);
      }
    }
  }
  const processedDiskPaths = new Set([...newPathByOldDisk.keys(), ...newPathByOldDisk.values()]);
  const extra = await compressRemainingStaticAssetsToWebp(manifestJson, blobMap, rawFileMap, processedDiskPaths);
  const totalCount = count + extra.count;
  const totalFallback = fallbackPng + extra.fallbackPng;
  const fmtTip = totalFallback > 0 ? `（当前 WebView 不支持 WebP 编码，${totalFallback} 张已回退 PNG）` : '';
  const extraTip = extra.count > 0 ? `，另将 ${extra.count} 张附带图压缩为 WebP` : '';
  return {
    skipped: false,
    count: totalCount,
    fallbackPng: totalFallback,
    notice: `已自动归一化 ${count} 张动作素材至 768×768 WebP 代理${extraTip}${fmtTip}`
  };
}

export async function buildSpecFromVirtualFiles(rawFiles, sourceName) {
  const files = unwrapTopFolder(
    rawFiles
      .map(f => ({ ...f, path: f.path.replace(/\\/g, '/').replace(/^\/+/, '') }))
      .filter(f => f.path && !f.path.startsWith('__MACOSX/') && !f.path.split('/').pop().startsWith('.'))
  );
  const blobMap = new Map();
  const rawFileMap = new Map();
  let manifestJson = null;

  for (const f of files) {
    if (f.path === 'character.json') {
      const txt = f.file ? await f.file.text() : new TextDecoder('utf-8').decode(f.data);
      manifestJson = JSON.parse(txt);
      continue;
    }
    if (!IMAGE_EXT_RE.test(f.path)) continue;
    rawFileMap.set(f.path, f.file || f.data);
    const blob = f.file || new Blob([f.data], {
      type: /\.gif$/i.test(f.path) ? 'image/gif'
        : /\.webp$/i.test(f.path) ? 'image/webp'
        : /\.png$/i.test(f.path) ? 'image/png' : 'image/jpeg'
    });
    const url = URL.createObjectURL(blob);
    setBlobMapUrl(blobMap, [f.path, f.path.toLowerCase()], url);
  }

  if (!manifestJson) {
    const imgs = files.filter(f => IMAGE_EXT_RE.test(f.path) && !f.path.startsWith('variants/'));
    if (!imgs.length) throw new Error('未找到 character.json 或图片素材');
    let avatar = '';
    const closedMap = new Map();
    const normal = [];
    for (const f of imgs) {
      const fname = f.path.split('/').pop();
      const stem = fname.replace(/\.[^.]+$/, '');
      const low = stem.toLowerCase();
      if (low === 'avatar') { avatar = f.path; continue; }
      if (low.endsWith('_closed')) { closedMap.set(low.slice(0, -7), f.path); continue; }
      normal.push({ stem, path: f.path });
    }
    if (!normal.length && avatar) normal.push({ stem: 'idle', path: avatar });

    const seqCount = new Map();
    for (const item of normal) {
      const sp = splitFrameStem(item.stem);
      if (sp) {
        const k = sp.base.toLowerCase();
        seqCount.set(k, (seqCount.get(k) || 0) + 1);
      }
    }
    const grouped = new Map();
    for (const item of normal) {
      const sp = splitFrameStem(item.stem);
      let aid = sanitizeId(item.stem, 'act');
      let idx = 0;
      if (sp && (seqCount.get(sp.base.toLowerCase()) || 0) >= 2) {
        aid = sanitizeId(sp.base, 'act');
        idx = sp.idx;
      }
      if (!grouped.has(aid)) grouped.set(aid, []);
      grouped.get(aid).push({ idx, path: item.path });
    }

    const actions = [];
    const bindings = {};
    for (const [aid, list] of grouped) {
      list.sort((a, b) => a.idx - b.idx || a.path.localeCompare(b.path));
      if (!avatar) avatar = list[0].path;
      const slot = guessBindingSlot(aid);
      if (slot && !bindings[slot]) bindings[slot] = aid;
      const closedFile = closedMap.get(aid.toLowerCase());
      actions.push({
        id: aid,
        label: aid,
        category: slot && slot !== 'default' ? 'trigger' : 'idle',
        playback: 'loop',
        frameDur: 0.24,
        dwell: [8, 18],
        frames: list.map(x => ({ file: x.path })),
        blink: closedFile ? { mode: 'frame', closedFile } : { mode: 'none' }
      });
    }
    manifestJson = {
      schemaVersion: 1,
      id: sanitizeId(sourceName, 'custom'),
      name: sourceName || 'custom',
      version: '1.0.0',
      avatar,
      defaultScale: 0.35,
      defaultAction: bindings.default || actions[0].id,
      canvas: { width: 600, height: 600, anchorX: 300, anchorY: 480, headTopY: 80, feetY: 540 },
      variants: [{ id: 'default', name: '默认', dir: '' }],
      bindings,
      actions
    };
  }

  const meta = allocateUniqueCharMeta(manifestJson.id, manifestJson.name || sourceName, sourceName || 'custom');
  manifestJson.id = meta.id;
  manifestJson.name = meta.name;
  const repaired = sanitizeImportedManifest(manifestJson, blobMap);
  const normPack = await normalizeImportedPack(manifestJson, blobMap, rawFileMap);

  const spec = normalizeManifest(manifestJson, {
    id: meta.id,
    blobMap,
    rawFileMap
  });
  const notices = [];
  if (meta.notice) notices.push(meta.notice);
  if (repaired) notices.push('已自动清理无效变体/封面路径');
  if (normPack && normPack.notice) notices.push(normPack.notice);
  spec._notice = notices.join('；');
  return spec;
}

