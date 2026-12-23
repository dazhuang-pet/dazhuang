#!/usr/bin/env python3
"""
DeskBoy 角色素材「母版备份 + 运行时代理」归一化脚本。

默认规范：
- 母版备份目录：仓库根目录 assets_originals/<char_id>/...（绝不覆盖已存在的母版，不打入安装包）
- 运行时代理图：768x768 无损透明 WebP，四周保留 8px 安全透明留白（给 _pinEnv 微动留出边界余量）
- 缩放策略：按角色全部动作帧的联合包围盒（Union Bounding Box）统一缩放与居中，
  严格保留站立/坐姿/下蹲/躺姿之间的相对身高与基准偏移。

用法示例：
  python3 scripts/normalize_assets.py --dry-run
  python3 scripts/normalize_assets.py --char-id dazhuang --target src/assets
  python3 scripts/normalize_assets.py --char-id my_char --target /path/to/char --manifest /path/to/char/character.json
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

try:
    from PIL import Image
except ImportError:
    print("ERROR: 需要安装 Pillow (pip install pillow)", file=sys.stderr)
    sys.exit(1)

SUPPORTED_EXTS = {".png", ".webp", ".jpg", ".jpeg"}


def compute_opaque_bbox(img: Image.Image, alpha_threshold: int) -> Optional[Tuple[int, int, int, int]]:
    rgba = img.convert("RGBA")
    alpha = rgba.getchannel("A")
    mask = alpha.point(lambda a: 255 if a > alpha_threshold else 0)
    return mask.getbbox()  # (min_x, min_y, max_x_excl, max_y_excl) or None


def compute_union_bbox(
    entries: List[Tuple[Path, Path]],
    alpha_threshold: int,
) -> Optional[Tuple[int, int, int, int]]:
    ux0 = uy0 = None
    ux1 = uy1 = None
    for _, src_path in entries:
        with Image.open(src_path) as im:
            bb = compute_opaque_bbox(im, alpha_threshold)
            if not bb:
                continue
            x0, y0, x1, y1 = bb
            ux0 = x0 if ux0 is None else min(ux0, x0)
            uy0 = y0 if uy0 is None else min(uy0, y0)
            ux1 = x1 if ux1 is None else max(ux1, x1)
            uy1 = y1 if uy1 is None else max(uy1, y1)
    if ux0 is None:
        return None
    return (ux0, uy0, ux1, uy1)


def backup_original(src: Path, rel: Path, originals_root: Path, char_id: str, dry_run: bool) -> Path:
    dst = originals_root / char_id / rel
    if dst.exists():
        return dst
    if not dry_run:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    return dst


def collect_images(target_dir: Path) -> List[Path]:
    files: List[Path] = []
    for p in sorted(target_dir.rglob("*")):
        if p.is_file() and p.suffix.lower() in SUPPORTED_EXTS:
            files.append(p)
    return files


def make_transform(
    union_bbox: Tuple[int, int, int, int],
    canvas_size: int,
    safe_pad: int,
) -> Tuple[float, float, float, int, int]:
    ux0, uy0, ux1, uy1 = union_bbox
    uw = max(1, ux1 - ux0)
    uh = max(1, uy1 - uy0)
    inner = max(1, canvas_size - 2 * safe_pad)
    scale = min(inner / uw, inner / uh)
    dw = max(1, round(uw * scale))
    dh = max(1, round(uh * scale))
    ox = round((canvas_size - dw) * 0.5)
    oy = round((canvas_size - dh) * 0.5)
    return scale, ox, oy, ux0, uy0


def render_proxy(
    src_path: Path,
    union_bbox: Tuple[int, int, int, int],
    canvas_size: int,
    safe_pad: int,
) -> Tuple[Image.Image, Dict[str, float]]:
    scale, ox, oy, ux0, uy0 = make_transform(union_bbox, canvas_size, safe_pad)
    with Image.open(src_path) as raw:
        im = raw.convert("RGBA")
        sw, sh = im.size
        ux1, uy1 = union_bbox[2], union_bbox[3]
        uw = max(1, ux1 - ux0)
        uh = max(1, uy1 - uy0)
        dw = max(1, round(uw * scale))
        dh = max(1, round(uh * scale))
        # 先按角色级联合包围盒裁剪再缩放贴回 (ox, oy)，
        # 既严格保持不同动作之间的相对身高与脚底基准线，又杜绝 Lanczos 振铃溢出到 8px 安全留白区。
        cropped = im.crop(union_bbox)
        resized = cropped.resize((dw, dh), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
        canvas.alpha_composite(resized, (ox, oy))
        meta = {
            "src_w": float(sw),
            "src_h": float(sh),
            "scale": scale,
            "offset_x": float(ox - ux0 * scale),
            "offset_y": float(oy - uy0 * scale),
        }
        return canvas, meta


def remap_point(x: float, y: float, meta: Dict[str, float]) -> Tuple[float, float]:
    s = meta["scale"]
    return (x * s + meta["offset_x"], y * s + meta["offset_y"])


def remap_norm_box(
    box: List[float],
    meta: Dict[str, float],
    canvas_size: int,
) -> List[float]:
    if not isinstance(box, list) or len(box) < 4:
        return box
    sw, sh = meta["src_w"], meta["src_h"]
    x0, y0 = remap_point(float(box[0]) * sw, float(box[1]) * sh, meta)
    x1, y1 = remap_point(float(box[2]) * sw, float(box[3]) * sh, meta)
    c = max(1.0, float(canvas_size))
    nx0 = max(0.0, min(1.0, x0 / c))
    ny0 = max(0.0, min(1.0, y0 / c))
    nx1 = max(0.0, min(1.0, x1 / c))
    ny1 = max(0.0, min(1.0, y1 / c))
    out = [round(min(nx0, nx1), 3), round(min(ny0, ny1), 3), round(max(nx0, nx1), 3), round(max(ny0, ny1), 3)]
    if out[2] - out[0] < 0.01:
        out[2] = round(min(1.0, out[0] + 0.01), 3)
    if out[3] - out[1] < 0.01:
        out[3] = round(min(1.0, out[1] + 0.01), 3)
    return out


def remap_manifest(
    manifest_path: Path,
    meta_by_rel: Dict[str, Dict[str, float]],
    canvas_size: int,
    dry_run: bool,
) -> None:
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    raw_actions = data.get("actions", [])
    act_iter = raw_actions.values() if isinstance(raw_actions, dict) else raw_actions
    for act in act_iter:
        if not isinstance(act, dict):
            continue
        frames = act.get("frames") or []
        first_meta = None
        for idx, fr in enumerate(frames):
            rel = str(fr.get("file", "")).replace("\\", "/")
            if fr.get("noLegacyRef") is True and rel.lower().endswith(".webp") and fr.get("proxySize") == canvas_size:
                continue
            meta = meta_by_rel.get(rel)
            if not meta:
                continue
            if idx == 0:
                first_meta = meta
            if "ax" in fr and "ay" in fr:
                nax, nay = remap_point(float(fr["ax"]), float(fr["ay"]), meta)
                fr["ax"] = round(nax)
                fr["ay"] = round(nay)
            if "s" in fr and meta["scale"] > 0:
                fr["s"] = round(float(fr["s"]) / meta["scale"], 4)
            fr.pop("refSize", None)
            fr["noLegacyRef"] = True
            fr["proxySize"] = canvas_size
            new_rel = str(Path(rel).with_suffix(".webp")).replace("\\", "/")
            fr["file"] = new_rel
        if first_meta:
            gp = act.get("grabPoint")
            if isinstance(gp, dict) and "x" in gp and "y" in gp:
                ngx, ngy = remap_point(float(gp["x"]), float(gp["y"]), first_meta)
                gp["x"] = round(max(0.0, min(canvas_size, ngx)))
                gp["y"] = round(max(0.0, min(canvas_size, ngy)))
            mm = (act.get("effects") or {}).get("microMotion")
            if isinstance(mm, dict):
                if isinstance(mm.get("box"), list):
                    mm["box"] = remap_norm_box(mm["box"], first_meta, canvas_size)
                if isinstance(mm.get("regions"), list):
                    for reg in mm["regions"]:
                        if isinstance(reg, dict) and isinstance(reg.get("box"), list):
                            reg["box"] = remap_norm_box(reg["box"], first_meta, canvas_size)
            bl = act.get("blink")
            if isinstance(bl, dict) and isinstance(bl.get("eyeFixed"), list):
                new_eyes = []
                for eb in bl["eyeFixed"]:
                    if not isinstance(eb, list) or len(eb) < 4:
                        continue
                    x0, y0 = remap_point(float(eb[0]), float(eb[1]), first_meta)
                    x1, y1 = remap_point(float(eb[2]), float(eb[3]), first_meta)
                    nb = [
                        round(max(0.0, min(canvas_size, min(x0, x1)))),
                        round(max(0.0, min(canvas_size, min(y0, y1)))),
                        round(max(0.0, min(canvas_size, max(x0, x1)))),
                        round(max(0.0, min(canvas_size, max(y0, y1)))),
                    ]
                    if len(eb) >= 5:
                        nb.append(eb[4])
                    new_eyes.append(nb)
                bl["eyeFixed"] = new_eyes
    if not dry_run:
        tmp = manifest_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, manifest_path)


def run(args: argparse.Namespace) -> int:
    target_dir = Path(args.target).resolve()
    originals_root = Path(args.originals).resolve()
    if not target_dir.is_dir():
        print(f"ERROR: 目标目录不存在: {target_dir}", file=sys.stderr)
        return 1

    imgs = collect_images(target_dir)
    if not imgs:
        print(f"INFO: 未找到待处理图片: {target_dir}")
        return 0

    # 幂等：始终优先从已备份的母版读取，防止重复压缩/重采样导致代际损失
    entries: List[Tuple[Path, Path]] = []
    before_bytes = 0
    for img_path in imgs:
        rel = img_path.relative_to(target_dir)
        before_bytes += img_path.stat().st_size
        stem_dir = (originals_root / args.char_id / rel).parent
        existing_master = None
        if stem_dir.is_dir():
            for ext in (".png", ".webp", ".jpg", ".jpeg"):
                cand = stem_dir / (rel.stem + ext)
                if cand.is_file():
                    existing_master = cand
                    break
        if existing_master is not None:
            src_for_render = existing_master
        else:
            master_path = backup_original(img_path, rel, originals_root, args.char_id, args.dry_run)
            src_for_render = master_path if master_path.exists() else img_path
        entries.append((rel, src_for_render))

    union_bbox = compute_union_bbox(entries, args.alpha_threshold)
    if not union_bbox:
        print("ERROR: 所有图片均为全透明，无法计算联合包围盒", file=sys.stderr)
        return 1

    print(
        f"CHAR={args.char_id} | frames={len(entries)} | union_bbox={union_bbox} "
        f"| target={args.size}x{args.size} (pad={args.pad}px, inner={args.size - 2 * args.pad}px)"
    )

    after_bytes = 0
    meta_by_rel: Dict[str, Dict[str, float]] = {}
    for rel, src_path in entries:
        proxy, meta = render_proxy(src_path, union_bbox, args.size, args.pad)
        rel_str = str(rel).replace("\\", "/")
        meta_by_rel[rel_str] = meta
        out_path = target_dir / rel.with_suffix(".webp")
        if args.dry_run:
            # 内存估算体积（仅 dry-run，不写盘）
            import io
            buf = io.BytesIO()
            proxy.save(buf, format="WEBP", lossless=True, quality=100, method=4)
            after_bytes += buf.tell()
            continue
        out_path.parent.mkdir(parents=True, exist_ok=True)
        proxy.save(out_path, format="WEBP", lossless=True, quality=100, method=6)
        after_bytes += out_path.stat().st_size
        orig_path = target_dir / rel
        if orig_path != out_path and orig_path.exists():
            orig_path.unlink()

    if args.manifest:
        mpath = Path(args.manifest).resolve()
        if mpath.is_file():
            remap_manifest(mpath, meta_by_rel, args.size, args.dry_run)
            print(f"MANIFEST updated: {mpath} (dry_run={args.dry_run})")

    delta = ((after_bytes - before_bytes) / max(1, before_bytes)) * 100.0
    print(
        f"DONE (dry_run={args.dry_run}): {before_bytes / 1024:.1f} KiB -> "
        f"{after_bytes / 1024:.1f} KiB ({delta:+.1f}%)"
    )
    return 0


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="DeskBoy 素材母版备份 + 768x768 无损 WebP 代理归一化")
    ap.add_argument("--char-id", default="dazhuang", help="角色 ID（决定 assets_originals/<char_id>/ 目录）")
    ap.add_argument("--target", default="src/assets", help="待归一化素材目录")
    ap.add_argument("--originals", default="assets_originals", help="无损母版备份根目录")
    ap.add_argument("--size", type=int, default=768, help="运行时代理方图边长（默认 768）")
    ap.add_argument("--pad", type=int, default=8, help="四周安全透明留白像素（默认 8）")
    ap.add_argument("--alpha-threshold", type=int, default=4, help="不透明判定 alpha 阈值（默认 4）")
    ap.add_argument("--manifest", default="", help="可选：待同步重投影坐标的 character.json 路径")
    ap.add_argument("--dry-run", action="store_true", help="仅预演统计，不写入磁盘")
    return ap.parse_args()


if __name__ == "__main__":
    raise SystemExit(run(parse_args()))
