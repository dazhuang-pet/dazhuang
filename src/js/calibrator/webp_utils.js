// 角色助手：无 DOM 依赖的 WebP 路径/魔数与导出 manifest 路径改写纯工具模块
export const RUNTIME_PROXY_SIZE = 768;
export const RUNTIME_SAFE_PAD = 8;
export const WEBP_ENCODE_QUALITY = 0.88;
export const STATIC_COMPRESSIBLE_EXT_RE = /\.(png|jpe?g|bmp|webp)$/i;

export function ensurePngExt(relPath) {
  return String(relPath).replace(/\.(jpe?g|gif|webp|bmp)$/i, '.png');
}

export function ensureWebpExt(relPath) {
  return String(relPath).replace(/\.(jpe?g|gif|png|webp|bmp)$/i, '.webp');
}

export function isWebpBytes(bytes) {
  if (!bytes || bytes.length < 12) return false;
  return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

export function isGifBytes(bytes) {
  if (!bytes || bytes.length < 6) return false;
  return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
}

// 检测 RIFF WebP 是否为多帧动图（VP8X Animation 标志位 0x02 或包含 ANIM / ANMF 块）
export function isAnimatedWebpBytes(bytes) {
  if (!isWebpBytes(bytes) || bytes.length < 20) return false;
  let off = 12;
  const len = bytes.length;
  while (off + 8 <= len) {
    const c0 = bytes[off], c1 = bytes[off + 1], c2 = bytes[off + 2], c3 = bytes[off + 3];
    const chunkSize = (bytes[off + 4] | (bytes[off + 5] << 8) | (bytes[off + 6] << 16) | (bytes[off + 7] << 24)) >>> 0;
    // VP8X: 0x56 0x50 0x38 0x58
    if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
      if (off + 8 < len && (bytes[off + 8] & 0x02) !== 0) return true;
    }
    // ANIM: 0x41 0x4E 0x49 0x4D | ANMF: 0x41 0x4E 0x4D 0x46
    if ((c0 === 0x41 && c1 === 0x4E && c2 === 0x49 && c3 === 0x4D)
      || (c0 === 0x41 && c1 === 0x4E && c2 === 0x4D && c3 === 0x46)) {
      return true;
    }
    const step = 8 + chunkSize + (chunkSize & 1);
    if (step <= 8 || off + step > len + 1) break;
    off += step;
  }
  return false;
}

export function isAnimatedImageBytes(bytes) {
  return isGifBytes(bytes) || isAnimatedWebpBytes(bytes);
}

// 按实际转码后的磁盘路径映射，同步更新导出 manifest 中的静态图路径为 .webp
export function rewriteManifestExportPaths(manifest, diskPathRemap) {
  if (!manifest || !(diskPathRemap instanceof Map) || !diskPathRemap.size) return manifest;
  const variants = Array.isArray(manifest.variants) && manifest.variants.length
    ? manifest.variants
    : [{ id: 'default', dir: '' }];
  const normDir = v => (v && v.dir ? String(v.dir).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '');
  const cleanRel = p => String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const toDiskPath = (v, rel) => {
    const c = cleanRel(rel);
    if (!c) return '';
    const d = normDir(v);
    if (!d) return c;
    return (c === d || c.startsWith(d + '/')) ? c : `${d}/${c}`;
  };
  const wasConvertedToWebp = (diskPath) => {
    const mapped = diskPathRemap.get(cleanRel(diskPath).toLowerCase());
    return !!(mapped && /\.webp$/i.test(mapped));
  };
  const rewriteForVariant = (v, rel) => {
    if (!rel || /\.gif$/i.test(rel)) return rel;
    const direct = cleanRel(rel);
    if (wasConvertedToWebp(toDiskPath(v, rel)) || wasConvertedToWebp(direct)) {
      return ensureWebpExt(rel);
    }
    return rel;
  };
  const rewriteShared = (rel, targetVariants = variants) => {
    if (!rel || /\.gif$/i.test(rel)) return rel;
    const direct = cleanRel(rel);
    if (wasConvertedToWebp(direct)) return ensureWebpExt(rel);
    if (!targetVariants.length) return rel;
    const allHit = targetVariants.every(v => wasConvertedToWebp(toDiskPath(v, rel)));
    return allHit ? ensureWebpExt(rel) : rel;
  };

  if (manifest.avatar) {
    manifest.avatar = rewriteForVariant(variants[0], manifest.avatar);
  }
  for (const v of variants) {
    if (v && v.avatar) v.avatar = rewriteForVariant(v, v.avatar);
  }
  const byId = new Map(variants.map(v => [v.id, v]));
  for (const act of (Array.isArray(manifest.actions) ? manifest.actions : [])) {
    if (!act) continue;
    const ovMap = (act.skinOverrides && typeof act.skinOverrides === 'object') ? act.skinOverrides : null;
    if (Array.isArray(act.frames)) {
      for (let i = 0; i < act.frames.length; i++) {
        const f = act.frames[i];
        if (!f || !f.file) continue;
        const users = variants.filter(v => {
          const ov = ovMap && ovMap[v.id];
          if (!ov) return true;
          const slot = i === 0 ? ov : (Array.isArray(ov.frames) ? ov.frames[i] : null);
          return !(slot && typeof slot.file === 'string' && slot.file.trim());
        });
        f.file = rewriteShared(f.file, users.length ? users : variants);
      }
    }
    if (act.blink && act.blink.closedFile) {
      const users = variants.filter(v => !(ovMap && ovMap[v.id] && ovMap[v.id].blink && ovMap[v.id].blink.closedFile));
      act.blink.closedFile = rewriteShared(act.blink.closedFile, users.length ? users : variants);
    }
    if (act.projectile && act.projectile.file) {
      const users = variants.filter(v => !(ovMap && ovMap[v.id] && ovMap[v.id].projectile && ovMap[v.id].projectile.file));
      act.projectile.file = rewriteShared(act.projectile.file, users.length ? users : variants);
    }
    if (ovMap) {
      for (const [vid, ov] of Object.entries(ovMap)) {
        const vObj = byId.get(vid);
        if (!ov || !vObj) continue;
        if (typeof ov.file === 'string' && ov.file.trim()) ov.file = rewriteForVariant(vObj, ov.file.trim());
        if (Array.isArray(ov.frames)) {
          for (const fo of ov.frames) {
            if (fo && typeof fo.file === 'string' && fo.file.trim()) fo.file = rewriteForVariant(vObj, fo.file.trim());
          }
        }
        if (ov.blink && ov.blink.closedFile) ov.blink.closedFile = rewriteForVariant(vObj, ov.blink.closedFile);
        if (ov.projectile && ov.projectile.file) ov.projectile.file = rewriteForVariant(vObj, ov.projectile.file);
      }
    }
  }
  return manifest;
}
