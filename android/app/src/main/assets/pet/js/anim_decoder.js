// 动图与静图统一加载器：支持 PNG / JPG / 静态 WebP 以及动态 GIF / WebP 多帧解码

const ANIM_EXT_MIME = {
  gif: 'image/gif',
  webp: 'image/webp',
  apng: 'image/apng'
};

function extOf(nameOrUrl) {
  const clean = String(nameOrUrl || '').split(/[?#]/)[0];
  const m = clean.match(/\.([a-zA-Z0-9]+)$/);
  return m ? m[1].toLowerCase() : '';
}

function makeFrameCanvas(src, w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  const cx = c.getContext('2d');
  cx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

// 资源上限（M19）：恶意/超大动图不得耗尽内存，请求挂起不得堵死换肤队列
const LOAD_TIMEOUT_MS = 15000;
const FETCH_TIMEOUT_MS = 20000;
const MAX_FRAMES = 300;
const MAX_DIM = 4096;
const MAX_TOTAL_PIXELS = 96 * 1024 * 1024; // 全部帧缩放后像素总和
const MAX_BLOB_BYTES = 64 * 1024 * 1024;
const MAX_CANVAS_DIM = 1024; // 单帧/动图帧落 canvas 时的边长上限（等比缩小，防内存暴涨与巨图闪烁）

function loadImageElement(url, timeoutMs = LOAD_TIMEOUT_MS) {
  return new Promise(resolve => {
    const img = new Image();
    let settled = false;
    const done = v => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = img.onerror = null;
      resolve(v);
    };
    const timer = setTimeout(() => done(null), timeoutMs); // 挂起超时按加载失败处理
    try {
      const resolved = new URL(url, location.href);
      if (resolved.protocol !== 'file:' && resolved.origin !== location.origin) {
        img.crossOrigin = 'anonymous';
      }
    } catch (_) { /* 忽略非法 URL */ }
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = url;
  });
}

/**
 * 解码单个 Blob（用于浏览器内本地选文件 / 解压 ZIP）
 */
function sniffAnimatedMime(bytes) {
  if (!bytes || bytes.length < 12) return '';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'image/gif';
  }
  return '';
}

export async function decodeBlobMedia(blob, fileName = '') {
  if (!blob || blob.size > MAX_BLOB_BYTES) return null;
  let mime = (blob && blob.type && blob.type !== 'application/octet-stream')
    ? blob.type
    : (ANIM_EXT_MIME[extOf(fileName)] || '');
  let buf = null;
  if (!mime && typeof ImageDecoder !== 'undefined') {
    try {
      const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
      mime = sniffAnimatedMime(head);
    } catch (_) {}
  }
  if (mime && typeof ImageDecoder !== 'undefined' && (mime === 'image/gif' || mime === 'image/webp' || mime === 'image/apng')) {
    try {
      const supported = await ImageDecoder.isTypeSupported(mime);
      if (supported) {
        buf = buf || await blob.arrayBuffer();
        const decoder = new ImageDecoder({ data: buf, type: mime });
        let timedOut = false;
        const decodeTimer = setTimeout(() => {
          timedOut = true;
          try { decoder.close(); } catch (_) {}
        }, LOAD_TIMEOUT_MS);
        try {
          await decoder.tracks.ready;
          if (decoder.completed && typeof decoder.completed.then === 'function') {
            await decoder.completed.catch(() => {});
          }
          const track = decoder.tracks.selectedTrack;
          const count = track ? track.frameCount : 0;
          if (count >= 1 && count <= MAX_FRAMES) {
            const frames = [];
            let w = 0, h = 0, totalPixels = 0, overLimit = false;
            for (let i = 0; i < count; i++) {
              if (timedOut) { overLimit = true; break; }
              const res = await decoder.decode({ frameIndex: i });
              const vf = res.image;
              try {
                const fw = vf.displayWidth || vf.codedWidth;
                const fh = vf.displayHeight || vf.codedHeight;
                if (fw > MAX_DIM || fh > MAX_DIM) {
                  overLimit = true;
                  break;
                }
                const k = Math.min(1, MAX_CANVAS_DIM / Math.max(1, fw), MAX_CANVAS_DIM / Math.max(1, fh));
                const dw = Math.max(1, Math.round(fw * k));
                const dh = Math.max(1, Math.round(fh * k));
                totalPixels += dw * dh;
                if (totalPixels > MAX_TOTAL_PIXELS) {
                  overLimit = true;
                  break;
                }
                w = w || dw;
                h = h || dh;
                const canvas = makeFrameCanvas(vf, dw, dh);
                const dur = count === 1 ? null : Math.max(0.02, (vf.duration || 100000) / 1e6);
                frames.push({ source: canvas, dur });
              } finally {
                vf.close(); // 异常路径也释放帧（M19）
              }
            }
            if ((!overLimit && !timedOut && frames.length) || frames.length >= 2) {
              return { animated: frames.length > 1, mime, width: w, height: h, frames };
            }
            // 超限/超时/无帧：落到下方静图路径，至少显示首帧
          }
        } finally {
          clearTimeout(decodeTimer);
          try { decoder.close(); } catch (_) {} // 所有路径关闭解码器（M19）
        }
      }
    } catch (_) {
      // 回退到常规 Image 解码
    }
  }

  const objUrl = URL.createObjectURL(blob);
  const img = await loadImageElement(objUrl);
  if (!img) {
    URL.revokeObjectURL(objUrl);
    return null;
  }
  // 静图落 canvas 前等比压到上限内，防超大图一张吃掉数百 MB
  const nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
  const k = Math.min(1, MAX_CANVAS_DIM / Math.max(1, nw), MAX_CANVAS_DIM / Math.max(1, nh));
  const canvas = makeFrameCanvas(img, Math.round(nw * k), Math.round(nh * k));
  URL.revokeObjectURL(objUrl);
  return {
    animated: false,
    mime: mime || 'image/png',
    width: canvas.width,
    height: canvas.height,
    frames: [{ source: canvas, dur: null }]
  };
}

/**
 * 按候选 URL 列表依次尝试加载图片或动态 GIF/WebP。
 * 返回 { animated, width, height, url, frames: [{ source, dur }] } 或 null。
 */
export async function loadMediaFrames(urls, hintName = '', opts = {}) {
  const list = Array.isArray(urls) ? urls.filter(Boolean) : [urls].filter(Boolean);
  const staticOnly = !!(opts && opts.staticOnly);
  for (const url of list) {
    const ext = extOf(url) || extOf(hintName);
    const animMime = ANIM_EXT_MIME[ext];
    // 只有对 .gif / .webp / .apng 且支持 ImageDecoder（且非静态资源）时尝试 fetch 多帧解码
    if (!staticOnly && animMime && typeof ImageDecoder !== 'undefined' && !url.startsWith('file:')) {
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : 0;
        let resp;
        try {
          resp = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
        } finally {
          if (timer) clearTimeout(timer);
        }
        if (resp.status === 404 || resp.status === 403) {
          continue;
        }
        if (resp.ok) {
          const cl = Number(resp.headers.get('content-length') || 0);
          if (cl > MAX_BLOB_BYTES) continue;
          const blob = await resp.blob();
          const decoded = await decodeBlobMedia(blob, hintName || url);
          if (decoded) {
            return { ...decoded, url };
          }
        }
      } catch (_) {
        // fetch 或解码失败时继续尝试普通 Image 回退
      }
    }
    const img = await loadImageElement(url);
    if (img) {
      const nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
      // 超大静图等比压进 canvas，避免原图解码位图常驻（M19）
      const k = Math.min(1, MAX_CANVAS_DIM / Math.max(1, nw), MAX_CANVAS_DIM / Math.max(1, nh));
      const source = k < 1 ? makeFrameCanvas(img, Math.round(nw * k), Math.round(nh * k)) : img;
      return {
        animated: false,
        mime: animMime || 'image/png',
        width: source.width || nw,
        height: source.height || nh,
        url,
        frames: [{ source, dur: null }]
      };
    }
  }
  return null;
}
