use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static CHAR_REV: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
static WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
static CHAR_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();

fn char_lock(id: &str) -> Arc<Mutex<()>> {
    let map = CHAR_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut g = map.lock().unwrap_or_else(|e| e.into_inner());
    g.entry(id.to_ascii_lowercase())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

const RESERVED_ID: &str = "dazhuang";
const RESERVED_IDS: &[&str] = &["dazhuang", "dazhuang_online", "builtin", "default", "assets"];
const RESERVED_NAMES: &[&str] = &["大壮", "dazhuang", "默认大壮"];
const MAX_ZIP_FILES: usize = 2000;
const MAX_ZIP_BYTES: u64 = 200 * 1024 * 1024;
const ALLOWED_EXTS: &[&str] = &["png", "gif", "webp", "jpg", "jpeg", "json"];
const IMAGE_EXTS: &[&str] = &["png", "gif", "webp", "jpg", "jpeg"];

#[derive(Serialize, Clone)]
pub struct CharacterEntry {
    pub id: String,
    pub dir: String,
    pub rev: u64,
    pub manifest: Option<serde_json::Value>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    #[serde(default)]
    pub override_files: Vec<String>,
}

pub fn characters_dir(config_path: &Path) -> PathBuf {
    config_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("characters")
}

fn is_win_device_name(id: &str) -> bool {
    let stem = id.split('.').next().unwrap_or(id);
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && !is_win_device_name(id)
}

fn is_reserved_id(id: &str) -> bool {
    let low = id.to_ascii_lowercase();
    RESERVED_IDS.iter().any(|r| *r == low)
}

fn is_non_builtin_reserved_id(id: &str) -> bool {
    is_reserved_id(id) && !id.eq_ignore_ascii_case(RESERVED_ID)
}

fn is_reserved_name(name: &str) -> bool {
    let low = name.trim().to_ascii_lowercase();
    RESERVED_NAMES.iter().any(|r| *r == low)
}

fn sanitize_id(raw: &str, fallback: &str) -> String {
    let mut s = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            s.push(ch.to_ascii_lowercase());
        } else if (ch.is_whitespace() || ch == '.') && !s.ends_with('_') && !s.is_empty() {
            s.push('_');
        }
    }
    let trimmed = s.trim_matches(|c| c == '_' || c == '-').to_string();
    let base = if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    };
    let mut out = if base.len() > 48 {
        base[..48].to_string()
    } else {
        base
    };
    if out.is_empty() {
        out = format!("{}_custom", fallback);
    } else if is_reserved_id(&out) || is_win_device_name(&out) {
        out = format!("{}_custom", out);
    }
    out
}

fn path_taken(p: &Path) -> bool {
    // 断裂 symlink 的 exists() 为 false，但 rename 过去仍会失败/覆盖，必须算占用
    fs::symlink_metadata(p).is_ok()
}

fn unique_id(root: &Path, desired: &str) -> String {
    let base = sanitize_id(desired, "character");
    if !path_taken(&root.join(&base)) && !is_reserved_id(&base) {
        return base;
    }
    for idx in 2..=999 {
        let cand = format!("{}-{}", base, idx);
        if !path_taken(&root.join(&cand)) && !is_reserved_id(&cand) {
            return cand;
        }
    }
    format!("{}-{}", base, now_millis())
}

fn collect_existing_names(root: &Path, exclude_id: Option<&str>) -> HashSet<String> {
    let mut names = HashSet::new();
    for r in RESERVED_NAMES {
        names.insert((*r).to_ascii_lowercase());
    }
    let Ok(rd) = fs::read_dir(root) else {
        return names;
    };
    for item in rd.flatten() {
        let p = item.path();
        if !p.is_dir() {
            continue;
        }
        let Some(id) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if id.starts_with('.') || exclude_id == Some(id) {
            continue;
        }
        let mp = p.join("character.json");
        if let Ok(raw) = fs::read_to_string(&mp) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(n) = val.get("name").and_then(|v| v.as_str()) {
                    let t = n.trim();
                    if !t.is_empty() {
                        names.insert(t.to_ascii_lowercase());
                    }
                }
            }
        }
    }
    names
}

fn unique_display_name(root: &Path, raw_name: &str, exclude_id: Option<&str>) -> (String, bool) {
    let base = raw_name.trim();
    let base = if base.is_empty() { "自定义角色" } else { base };
    let taken = collect_existing_names(root, exclude_id);
    if !taken.contains(&base.to_ascii_lowercase()) {
        return (base.to_string(), false);
    }
    if is_reserved_name(base) {
        let first = format!("{} (自定义)", base);
        if !taken.contains(&first.to_ascii_lowercase()) {
            return (first, true);
        }
        for idx in 2..=999 {
            let cand = format!("{} (自定义 {})", base, idx);
            if !taken.contains(&cand.to_ascii_lowercase()) {
                return (cand, true);
            }
        }
    }
    for idx in 2..=999 {
        let cand = format!("{} ({})", base, idx);
        if !taken.contains(&cand.to_ascii_lowercase()) {
            return (cand, true);
        }
    }
    (format!("{} ({})", base, now_millis()), true)
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file_rev(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or_else(now_millis)
}

fn monotonic_rev_for(id: &str, base: u64, bump: bool) -> u64 {
    let map = CHAR_REV.get_or_init(|| Mutex::new(HashMap::new()));
    let mut g = map.lock().unwrap_or_else(|e| e.into_inner());
    let key = id.to_ascii_lowercase();
    let cur = g.get(&key).copied().unwrap_or(0);
    let next = if bump {
        base.max(cur.saturating_add(1))
    } else {
        base.max(cur)
    };
    g.insert(key, next);
    next
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("json") => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn has_allowed_ext(path: &Path, allow: &[&str]) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let low = e.to_ascii_lowercase();
            allow.contains(&low.as_str())
        })
        .unwrap_or(false)
}

pub fn allowed_cors_origin(req: &tauri::http::Request<Vec<u8>>) -> Option<&'static str> {
    let origin = req.headers().get("origin")?.to_str().ok()?;
    match origin {
        "http://tauri.localhost" => Some("http://tauri.localhost"),
        "https://tauri.localhost" => Some("https://tauri.localhost"),
        "tauri://localhost" => Some("tauri://localhost"),
        "http://localhost:1420" => Some("http://localhost:1420"),
        _ => None,
    }
}

fn protocol_response(
    status: u16,
    content_type: &str,
    body: Vec<u8>,
    cache_immutable: bool,
    cors_origin: Option<&'static str>,
) -> tauri::http::Response<Vec<u8>> {
    let cc = if status == 200 && cache_immutable {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let mut b = tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Access-Control-Allow-Methods", "GET, OPTIONS")
        .header("Access-Control-Allow-Headers", "Content-Type")
        .header("Vary", "Origin")
        .header("Cache-Control", cc);
    if let Some(origin) = cors_origin {
        b = b.header("Access-Control-Allow-Origin", origin);
    }
    b.body(body)
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

pub fn serve_protocol(
    root: &Path,
    req: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let cors_origin = allowed_cors_origin(&req);
    if req.method() == tauri::http::Method::OPTIONS {
        return protocol_response(204, "text/plain", Vec::new(), false, cors_origin);
    }
    let has_rev_query = req
        .uri()
        .query()
        .map(|q| q.split('&').any(|kv| kv.starts_with("v=")))
        .unwrap_or(false);
    let raw_path = req.uri().path().trim_start_matches('/');
    let mut parts = raw_path.splitn(2, '/');
    let char_id = percent_decode(parts.next().unwrap_or(""));
    let rel_raw = percent_decode(parts.next().unwrap_or(""));

    if !is_valid_id(&char_id) || rel_raw.is_empty() {
        return protocol_response(400, "text/plain; charset=utf-8", b"bad character path".to_vec(), false, cors_origin);
    }

    let mut clean_rel = PathBuf::new();
    for seg in rel_raw.replace('\\', "/").split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return protocol_response(403, "text/plain; charset=utf-8", b"forbidden".to_vec(), false, cors_origin);
        }
        clean_rel.push(seg);
    }

    let Ok(base) = root.join(&char_id).canonicalize() else {
        return protocol_response(404, "text/plain; charset=utf-8", b"character not found".to_vec(), false, cors_origin);
    };
    let Ok(target) = base.join(&clean_rel).canonicalize() else {
        return protocol_response(404, "text/plain; charset=utf-8", b"asset not found".to_vec(), false, cors_origin);
    };
    if !target.starts_with(&base) || !target.is_file() {
        return protocol_response(403, "text/plain; charset=utf-8", b"forbidden".to_vec(), false, cors_origin);
    }
    if !has_allowed_ext(&target, ALLOWED_EXTS) {
        return protocol_response(403, "text/plain; charset=utf-8", b"unsupported file type".to_vec(), false, cors_origin);
    }

    match fs::read(&target) {
        Ok(bytes) => protocol_response(200, content_type_for(&target), bytes, has_rev_query, cors_origin),
        Err(_) => protocol_response(404, "text/plain; charset=utf-8", b"read failed".to_vec(), false, cors_origin),
    }
}

fn collect_override_files_and_mtime_rec(
    base: &Path,
    cur: &Path,
    out: &mut Vec<String>,
    max_mtime: &mut u64,
) {
    if out.len() >= MAX_ZIP_FILES {
        return;
    }
    let Ok(rd) = fs::read_dir(cur) else {
        return;
    };
    for item in rd.flatten() {
        if out.len() >= MAX_ZIP_FILES {
            break;
        }
        let p = item.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if !name.starts_with('.') {
                collect_override_files_and_mtime_rec(base, &p, out, max_mtime);
            }
        } else if meta.is_file() && has_allowed_ext(&p, IMAGE_EXTS) {
            let mt = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            if mt > *max_mtime {
                *max_mtime = mt;
            }
            if let Ok(rel) = p.strip_prefix(base) {
                out.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
}

fn read_entry_with_rev(
    dir: &Path,
    id: &str,
    rev_override: Option<u64>,
    notice: Option<String>,
) -> CharacterEntry {
    let manifest_path = dir.join("character.json");
    let dir_str = dir.to_string_lossy().to_string();
    let mut override_files = Vec::new();
    let mut max_mtime = file_rev(&manifest_path);
    collect_override_files_and_mtime_rec(dir, dir, &mut override_files, &mut max_mtime);
    let rev = rev_override.unwrap_or_else(|| monotonic_rev_for(id, max_mtime, false));
    match fs::read_to_string(&manifest_path) {
        Ok(raw) => match serde_json::from_str::<serde_json::Value>(&raw) {
            Ok(mut val) => {
                if let Some(obj) = val.as_object_mut() {
                    obj.insert("id".to_string(), serde_json::Value::String(id.to_string()));
                    obj.remove("builtin");
                }
                CharacterEntry {
                    id: id.to_string(),
                    dir: dir_str,
                    rev,
                    manifest: Some(val),
                    error: None,
                    notice,
                    override_files,
                }
            }
            Err(e) => CharacterEntry {
                id: id.to_string(),
                dir: dir_str,
                rev,
                manifest: None,
                error: Some(format!("character.json 解析失败: {}", e)),
                notice,
                override_files,
            },
        },
        Err(e) => CharacterEntry {
            id: id.to_string(),
            dir: dir_str,
            rev,
            manifest: None,
            error: Some(format!("缺少 character.json: {}", e)),
            notice,
            override_files,
        },
    }
}

fn read_entry(dir: &Path, id: &str) -> CharacterEntry {
    read_entry_with_rev(dir, id, None, None)
}

pub fn list_characters(root: &Path) -> Vec<CharacterEntry> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in entries.flatten() {
        let path = item.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') || !is_valid_id(name) {
            continue;
        }
        if !path.join("character.json").exists() {
            continue;
        }
        out.push(read_entry(&path, name));
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

fn atomic_write_json(path: &Path, val: &serde_json::Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    let seq = WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_file_name(format!("character.json.tmp.{}.{}", std::process::id(), seq));
    fs::write(&tmp, text.as_bytes()).map_err(|e| e.to_string())?;
    for attempt in 0..3 {
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                if attempt < 2 {
                    std::thread::sleep(Duration::from_millis(20));
                    continue;
                }
                let _ = fs::remove_file(&tmp);
                return Err(e.to_string());
            }
        }
    }
    Ok(())
}

fn split_frame_stem(stem: &str) -> Option<(String, u32)> {
    let bytes = stem.as_bytes();
    let mut end = bytes.len();
    while end > 0 && bytes[end - 1].is_ascii_digit() {
        end -= 1;
    }
    if end == bytes.len() || end == 0 {
        return None;
    }
    let idx: u32 = stem[end..].parse().ok()?;
    let base = stem[..end].trim_end_matches(|c| c == '_' || c == '-' || c == ' ');
    if base.is_empty() {
        return None;
    }
    Some((base.to_string(), idx))
}

fn collect_images_in_dir(dir: &Path, rel_prefix: &str) -> Vec<(String, String)> {
    let mut files = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else {
        return files;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_file() || !has_allowed_ext(&p, IMAGE_EXTS) {
            continue;
        }
        if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
            let rel = if rel_prefix.is_empty() {
                fname.to_string()
            } else {
                format!("{}/{}", rel_prefix, fname)
            };
            files.push((fname.to_string(), rel));
        }
    }
    files.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    files
}

fn guess_binding_slot(action_id: &str) -> Option<&'static str> {
    let k = action_id.to_ascii_lowercase();
    if matches!(k.as_str(), "idle" | "glance" | "default" | "stand" | "sit") {
        return Some("default");
    }
    if matches!(k.as_str(), "drag" | "struggle" | "pick" | "picked" | "grab" | "hold") {
        return Some("drag");
    }
    if matches!(k.as_str(), "fall" | "fly" | "throwfly" | "throw_fly") {
        return Some("throwFly");
    }
    if matches!(k.as_str(), "tumble" | "land" | "throwland" | "throw_land") {
        return Some("throwLand");
    }
    if matches!(k.as_str(), "typing" | "type" | "keyboard" | "work") {
        return Some("typing");
    }
    if matches!(k.as_str(), "shy" | "hover" | "blush" | "pet") {
        return Some("hover");
    }
    if matches!(k.as_str(), "music" | "listen" | "hp" | "headphone" | "sing") {
        return Some("music");
    }
    if matches!(k.as_str(), "sign" | "remind" | "board" | "remindboard") {
        return Some("remindBoard");
    }
    if matches!(k.as_str(), "sock" | "throw" | "remindthrow" | "throw_prop") {
        return Some("remindThrow");
    }
    None
}

pub fn auto_generate_manifest(
    dir: &Path,
    char_id: &str,
    display_name: &str,
) -> Result<serde_json::Value, String> {
    let mut candidates = collect_images_in_dir(&dir.join("actions"), "actions");
    let root_imgs = collect_images_in_dir(dir, "");
    candidates.extend(root_imgs);

    if candidates.is_empty() {
        return Err("文件夹中未找到 PNG / GIF / WebP / JPG 图片".to_string());
    }

    let mut avatar_rel: Option<String> = None;
    let mut closed_map: HashMap<String, String> = HashMap::new();
    let mut projectile_rel: Option<String> = None;
    let mut normal_imgs: Vec<(String, String, String)> = Vec::new(); // (stem, rel, ext)

    for (fname, rel) in &candidates {
        let p = Path::new(fname);
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("action");
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("png")
            .to_ascii_lowercase();
        let low_stem = stem.to_ascii_lowercase();
        if low_stem == "avatar" {
            avatar_rel = Some(rel.clone());
            continue;
        }
        if low_stem == "sockfly" || low_stem == "projectile" || low_stem.ends_with("_fly") {
            projectile_rel = Some(rel.clone());
            continue;
        }
        if let Some(base) = low_stem.strip_suffix("_closed") {
            closed_map.insert(base.to_string(), rel.clone());
            continue;
        }
        normal_imgs.push((stem.to_string(), rel.clone(), ext));
    }

    if normal_imgs.is_empty() {
        if let Some(av) = &avatar_rel {
            normal_imgs.push(("idle".to_string(), av.clone(), "png".to_string()));
        } else if let Some(pr) = &projectile_rel {
            normal_imgs.push(("idle".to_string(), pr.clone(), "png".to_string()));
        }
    }

    // 分组识别序列帧（仅当同一前缀有 >= 2 帧时合并为多帧动作）
    struct ActionGroup {
        id: String,
        label: String,
        stem_low: String,
        frames: Vec<(u32, String, String)>,
    }
    let mut seq_buckets: BTreeMap<String, Vec<(u32, String, String, String)>> = BTreeMap::new();
    for (stem, rel, ext) in &normal_imgs {
        if let Some((base, idx)) = split_frame_stem(stem) {
            seq_buckets
                .entry(base.to_ascii_lowercase())
                .or_default()
                .push((idx, rel.clone(), ext.clone(), base.to_string()));
        }
    }

    let mut used_ids: HashSet<String> = HashSet::new();
    let mut alloc_unique_id = |desired: &str| -> String {
        let base = sanitize_id(desired, "act");
        if used_ids.insert(base.clone()) {
            return base;
        }
        for n in 2..=9999 {
            let cand = format!("{}_{}", base, n);
            if used_ids.insert(cand.clone()) {
                return cand;
            }
        }
        format!("{}_{}", base, now_millis())
    };

    let mut seq_groups: BTreeMap<String, ActionGroup> = BTreeMap::new();
    let mut singles: Vec<(String, String, String, String)> = Vec::new();
    for (stem, rel, ext) in &normal_imgs {
        if let Some((base, idx)) = split_frame_stem(stem) {
            let low = base.to_ascii_lowercase();
            if seq_buckets.get(&low).map(|v| v.len()).unwrap_or(0) >= 2 {
                let grp = seq_groups.entry(low.clone()).or_insert_with(|| ActionGroup {
                    id: alloc_unique_id(&base),
                    label: base.to_string(),
                    stem_low: low.clone(),
                    frames: Vec::new(),
                });
                grp.frames.push((idx, rel.clone(), ext.clone()));
                continue;
            }
        }
        singles.push((stem.clone(), rel.clone(), ext.clone(), stem.to_ascii_lowercase()));
    }

    let mut grouped: Vec<ActionGroup> = seq_groups.into_values().collect();
    for (stem, rel, ext, stem_low) in singles {
        let id = alloc_unique_id(&stem);
        grouped.push(ActionGroup {
            id,
            label: stem,
            stem_low,
            frames: vec![(0, rel, ext)],
        });
    }
    grouped.sort_by(|a, b| a.id.cmp(&b.id));

    let mut actions = Vec::new();
    let mut bindings = serde_json::Map::new();
    let mut first_action_id: Option<String> = None;

    for mut grp in grouped {
        let act_id = grp.id;
        grp.frames.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        if first_action_id.is_none() {
            first_action_id = Some(act_id.clone());
        }
        if avatar_rel.is_none() {
            avatar_rel = Some(grp.frames[0].1.clone());
        }

        let slot = guess_binding_slot(&grp.stem_low).or_else(|| guess_binding_slot(&act_id));
        if let Some(s) = slot {
            bindings
                .entry(s.to_string())
                .or_insert_with(|| serde_json::Value::String(act_id.clone()));
        }
        let category = match slot {
            Some("drag" | "throwFly" | "throwLand" | "typing" | "hover" | "music" | "remindBoard" | "remindThrow") => "trigger",
            _ => "idle",
        };
        let frame_objs: Vec<serde_json::Value> = grp
            .frames
            .iter()
            .map(|(_, rel, _)| serde_json::json!({ "file": rel }))
            .collect();

        let mut act_obj = serde_json::json!({
            "id": act_id,
            "label": grp.label,
            "category": category,
            "playback": "loop",
            "frameDur": 0.24,
            "dwell": [8, 18],
            "frames": frame_objs,
            "effects": {}
        });

        if let Some(closed_rel) = closed_map
            .get(&grp.stem_low)
            .or_else(|| closed_map.get(&act_id.to_ascii_lowercase()))
        {
            act_obj["blink"] = serde_json::json!({
                "mode": "frame",
                "closedFile": closed_rel
            });
        } else {
            act_obj["blink"] = serde_json::json!({ "mode": "none" });
        }

        if slot == Some("typing") {
            act_obj["effects"] = serde_json::json!({
                "typingBubbles": { "enabled": true, "origin": [0.5, 0.56] },
                "sweat": { "enabled": true, "origin": [0.5, 0.24] }
            });
        } else if slot == Some("drag") {
            act_obj["effects"] = serde_json::json!({
                "dizzy": { "enabled": true, "origin": [0.5, 0.14] }
            });
        } else if slot == Some("music") {
            act_obj["effects"] = serde_json::json!({
                "notes": { "enabled": true }
            });
        } else if slot == Some("remindThrow") {
            if let Some(pr) = &projectile_rel {
                act_obj["projectile"] = serde_json::json!({
                    "file": pr,
                    "launchFrame": frame_objs.len().saturating_sub(1),
                    "origin": [0.28, 0.3]
                });
            }
        }

        actions.push(act_obj);
    }

    let default_act = bindings
        .get("default")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or(first_action_id)
        .unwrap_or_else(|| "idle".to_string());
    bindings
        .entry("default".to_string())
        .or_insert_with(|| serde_json::Value::String(default_act.clone()));

    let mut variants = vec![serde_json::json!({ "id": "default", "name": "默认", "dir": "" })];
    if let Ok(rd) = fs::read_dir(dir.join("variants")) {
        let mut sub_names: Vec<String> = rd
            .flatten()
            .filter(|e| e.path().is_dir())
            .filter_map(|e| e.file_name().to_str().map(|s| s.to_string()))
            .collect();
        sub_names.sort();
        for sub in sub_names {
            variants.push(serde_json::json!({
                "id": sanitize_id(&sub, "variant"),
                "name": sub,
                "dir": format!("variants/{}", sub)
            }));
        }
    }

    Ok(serde_json::json!({
        "schemaVersion": 1,
        "id": char_id,
        "name": if display_name.trim().is_empty() { char_id } else { display_name.trim() },
        "version": "1.0.0",
        "avatar": avatar_rel.unwrap_or_default(),
        "defaultScale": 0.35,
        "defaultAction": default_act,
        "canvas": {
            "width": 600,
            "height": 712,
            "anchorX": 284,
            "anchorY": 496,
            "headTopY": 125,
            "feetY": 605,
            "effectiveH": 480
        },
        "variants": variants,
        "bindings": serde_json::Value::Object(bindings),
        "actions": actions
    }))
}

struct CopyBudget {
    files: usize,
    bytes: u64,
}

fn copy_dir_filtered(src: &Path, dst: &Path) -> Result<(), String> {
    let mut budget = CopyBudget { files: 0, bytes: 0 };
    copy_dir_inner(src, dst, 0, &mut budget)
}

fn copy_dir_inner(
    src: &Path,
    dst: &Path,
    depth: usize,
    budget: &mut CopyBudget,
) -> Result<(), String> {
    if depth > 16 {
        return Err("角色文件夹层级过深".to_string());
    }
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let rd = fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in rd.flatten() {
        // 不跟随 symlink：符号链接环会无限递归，链接到目录外也会把外部文件带进来
        match entry.file_type() {
            Ok(ft) if ft.is_symlink() => continue,
            Ok(_) => {}
            Err(_) => continue,
        }
        let sp = entry.path();
        let Some(name) = sp.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') || name == "__MACOSX" {
            continue;
        }
        let dp = dst.join(name);
        if sp.is_dir() {
            copy_dir_inner(&sp, &dp, depth + 1, budget)?;
        } else if sp.is_file() && has_allowed_ext(&sp, ALLOWED_EXTS) {
            budget.files += 1;
            if budget.files > MAX_ZIP_FILES {
                return Err(format!("角色文件数量过多（上限 {}）", MAX_ZIP_FILES));
            }
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            budget.bytes = budget.bytes.saturating_add(len);
            if budget.bytes > MAX_ZIP_BYTES {
                return Err("角色文件夹体积超过 200MB 上限".to_string());
            }
            fs::copy(&sp, &dp).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn collect_all_images_recursive(
    base: &Path,
    cur: &Path,
    out: &mut Vec<(String, String)>,
) {
    collect_images_inner(base, cur, out, 0);
}

fn collect_images_inner(base: &Path, cur: &Path, out: &mut Vec<(String, String)>, depth: usize) {
    if depth > 16 {
        return;
    }
    let Ok(rd) = fs::read_dir(cur) else {
        return;
    };
    for entry in rd.flatten() {
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        let p = entry.path();
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') || name == "__MACOSX" {
            continue;
        }
        if p.is_dir() {
            collect_images_inner(base, &p, out, depth + 1);
        } else if p.is_file() && has_allowed_ext(&p, IMAGE_EXTS) {
            if let Ok(rel) = p.strip_prefix(base) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                out.push((rel_str, name.to_string()));
            }
        }
    }
}

fn norm_rel_str(s: &str) -> String {
    s.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_start_matches('/')
        .to_string()
}

fn sanitize_manifest_assets(stage_dir: &Path, manifest: &mut serde_json::Value) -> bool {
    let mut modified = false;
    let mut all_images: Vec<(String, String)> = Vec::new();
    collect_all_images_recursive(stage_dir, stage_dir, &mut all_images);
    all_images.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));

    let mut exact_set: HashSet<String> = HashSet::new();
    let mut lower_map: HashMap<String, String> = HashMap::new();
    let mut basename_map: HashMap<String, String> = HashMap::new();
    let mut basename_dup: HashSet<String> = HashSet::new();
    for (rel, fname) in &all_images {
        exact_set.insert(rel.clone());
        lower_map
            .entry(rel.to_ascii_lowercase())
            .or_insert_with(|| rel.clone());
        let key = fname.to_ascii_lowercase();
        if basename_map.contains_key(&key) {
            basename_dup.insert(key);
        } else {
            basename_map.insert(key, rel.clone());
        }
    }

    // 1. 过滤无效的 variants（避免引用不存在的 standard/summer 子目录导致缩略图 404）
    let mut kept_dirs: Vec<String> = Vec::new();
    if let Some(vars) = manifest.get("variants").and_then(|v| v.as_array()).cloned() {
        let mut kept: Vec<serde_json::Value> = Vec::new();
        for v in vars {
            let dir_raw = v.get("dir").and_then(|d| d.as_str()).unwrap_or("");
            let dir_norm = norm_rel_str(dir_raw).trim_end_matches('/').to_string();
            let valid = if dir_norm.is_empty() {
                !all_images.is_empty()
            } else {
                let prefix_low = format!("{}/", dir_norm.to_ascii_lowercase());
                all_images
                    .iter()
                    .any(|(rel, _)| rel.to_ascii_lowercase().starts_with(&prefix_low))
            };
            if valid {
                kept_dirs.push(dir_norm);
                kept.push(v);
            } else {
                modified = true;
            }
        }
        if kept.is_empty() {
            kept.push(serde_json::json!({ "id": "default", "name": "默认", "dir": "" }));
            kept_dirs = vec![String::new()];
            modified = true;
        }
        if let Some(obj) = manifest.as_object_mut() {
            obj.insert("variants".to_string(), serde_json::Value::Array(kept));
        }
    }
    if kept_dirs.is_empty() {
        kept_dirs.push(String::new());
    }

    let resolve_existing_rel = |candidate: &str| -> Option<String> {
        let c = norm_rel_str(candidate);
        if c.is_empty() {
            return None;
        }
        for vd in &kept_dirs {
            let full = if vd.is_empty() {
                c.clone()
            } else {
                format!("{}/{}", vd, c)
            };
            if exact_set.contains(&full) {
                return Some(c);
            }
            if let Some(actual_full) = lower_map.get(&full.to_ascii_lowercase()) {
                let prefix = format!("{}/", vd);
                if let Some(stripped) = actual_full.get(prefix.len()..) {
                    return Some(stripped.to_string());
                }
                return Some(c);
            }
        }
        if exact_set.contains(&c) {
            return Some(c);
        }
        if let Some(actual) = lower_map.get(&c.to_ascii_lowercase()) {
            return Some(actual.clone());
        }
        None
    };

    let fallback_by_basename = |candidate: &str| -> Option<String> {
        let c = norm_rel_str(candidate);
        let fname = c.rsplit('/').next().unwrap_or(&c).to_ascii_lowercase();
        // 同名图在多个 variant 里都有时不猜，避免选错 variant 的图
        if basename_dup.contains(&fname) {
            return None;
        }
        basename_map.get(&fname).cloned()
    };

    // 2. 修复 action frames / blink / projectile 中的缺失路径
    let mut first_action_file: Option<String> = None;
    if let Some(actions) = manifest.get_mut("actions").and_then(|v| v.as_array_mut()) {
        for act in actions.iter_mut() {
            if let Some(frames) = act.get_mut("frames").and_then(|v| v.as_array_mut()) {
                for f in frames.iter_mut() {
                    let file_str = f.get("file").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let fixed = resolve_existing_rel(&file_str)
                        .or_else(|| fallback_by_basename(&file_str));
                    if let Some(rel) = fixed {
                        if rel != file_str {
                            if let Some(fo) = f.as_object_mut() {
                                fo.insert("file".to_string(), serde_json::Value::String(rel.clone()));
                            }
                            modified = true;
                        }
                        if first_action_file.is_none() {
                            first_action_file = Some(rel);
                        }
                    }
                }
            }
            if let Some(closed) = act
                .get("blink")
                .and_then(|b| b.get("closedFile"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
            {
                if resolve_existing_rel(&closed).is_none() {
                    if let Some(rel) = fallback_by_basename(&closed) {
                        if let Some(bobj) = act.get_mut("blink").and_then(|b| b.as_object_mut()) {
                            bobj.insert("closedFile".to_string(), serde_json::Value::String(rel));
                            modified = true;
                        }
                    }
                }
            }
            if let Some(proj) = act
                .get("projectile")
                .and_then(|p| p.get("file"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
            {
                if resolve_existing_rel(&proj).is_none() {
                    if let Some(rel) = fallback_by_basename(&proj) {
                        if let Some(pobj) = act.get_mut("projectile").and_then(|p| p.as_object_mut()) {
                            pobj.insert("file".to_string(), serde_json::Value::String(rel));
                            modified = true;
                        }
                    }
                }
            }
        }
    }

    // 3. 修复缺失的 avatar（例如导出自大壮但未带 avatar_shy.png）
    let cur_avatar = manifest
        .get("avatar")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if resolve_existing_rel(&cur_avatar).is_none() {
        let replacement = fallback_by_basename(&cur_avatar)
            .or(first_action_file.clone())
            .or_else(|| all_images.first().map(|(rel, _)| rel.clone()));
        if let Some(av) = replacement {
            if let Some(obj) = manifest.as_object_mut() {
                obj.insert("avatar".to_string(), serde_json::Value::String(av));
            }
            modified = true;
        }
    }

    modified
}

fn finalize_staged_import(
    root: &Path,
    staged: &Path,
    fallback_name: &str,
) -> Result<CharacterEntry, String> {
    let manifest_path = staged.join("character.json");
    let had_manifest = manifest_path.exists();
    let mut manifest = if had_manifest {
        let raw = fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
        let val: serde_json::Value =
            serde_json::from_str(&raw).map_err(|e| format!("character.json 解析失败: {}", e))?;
        if !val.get("actions").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false) {
            return Err("character.json 缺少非空的 actions 数组".to_string());
        }
        val
    } else {
        auto_generate_manifest(staged, &sanitize_id(fallback_name, "char"), fallback_name)?
    };

    let raw_id = manifest
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback_name)
        .to_string();
    let final_id = unique_id(root, &raw_id);
    let id_changed = !raw_id.trim().eq_ignore_ascii_case(&final_id);

    let raw_name = manifest
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback_name)
        .to_string();
    let (final_name, name_changed) = unique_display_name(root, &raw_name, None);

    if let Some(obj) = manifest.as_object_mut() {
        obj.remove("builtin");
        obj.insert("id".to_string(), serde_json::Value::String(final_id.clone()));
        obj.insert("name".to_string(), serde_json::Value::String(final_name.clone()));
    }

    let repaired = sanitize_manifest_assets(staged, &mut manifest);
    // actions 非空但帧全部指向不存在的文件时导入直接报错，
    // 不留一个 registry 里无有效动作的角色
    {
        let mut images: Vec<(String, String)> = Vec::new();
        collect_all_images_recursive(staged, staged, &mut images);
        let basenames: HashSet<String> = images
            .iter()
            .map(|(_, f)| f.to_ascii_lowercase())
            .collect();
        let has_valid_frame = manifest
            .get("actions")
            .and_then(|v| v.as_array())
            .map(|acts| {
                acts.iter().any(|act| {
                    act.get("frames")
                        .and_then(|v| v.as_array())
                        .map(|frames| {
                            frames.iter().any(|f| {
                                f.get("file")
                                    .and_then(|v| v.as_str())
                                    .map(|file| {
                                        if file.starts_with("http://")
                                            || file.starts_with("https://")
                                            || file.starts_with("data:")
                                            || file.starts_with("blob:")
                                        {
                                            return true;
                                        }
                                        let base = file
                                            .replace('\\', "/")
                                            .rsplit('/')
                                            .next()
                                            .unwrap_or(file)
                                            .to_ascii_lowercase();
                                        basenames.contains(&base)
                                    })
                                    .unwrap_or(false)
                            })
                        })
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        if !has_valid_frame {
            return Err("角色包里没有可用的动作图片".to_string());
        }
    }
    atomic_write_json(&manifest_path, &manifest)?;

    let final_dir = root.join(&final_id);
    if path_taken(&final_dir) {
        return Err("目标角色目录已存在，导入已取消".to_string());
    }
    if fs::rename(staged, &final_dir).is_err() {
        // 跨盘 rename 失败才走复制；复制失败清掉半成品，不合并覆盖已有角色
        if let Err(e) = copy_dir_filtered(staged, &final_dir) {
            let _ = fs::remove_dir_all(&final_dir);
            return Err(e);
        }
        let _ = fs::remove_dir_all(staged);
    }
    let rev = monotonic_rev_for(&final_id, now_millis(), true);
    let mut parts: Vec<String> = Vec::new();
    if name_changed || id_changed {
        parts.push(format!(
            "检测到与内置或已有资源重名，已自动保存为「{}」（ID: {}）",
            final_name, final_id
        ));
    }
    if had_manifest && repaired {
        parts.push("已自动修复缺失的封面/变体路径".to_string());
    }
    let notice = if parts.is_empty() {
        None
    } else {
        Some(parts.join("；"))
    };
    Ok(read_entry_with_rev(&final_dir, &final_id, Some(rev), notice))
}

static STAGE_SEQ: AtomicU64 = AtomicU64::new(0);

fn unique_stage_dir(root: &Path, prefix: &str) -> Result<PathBuf, String> {
    for _ in 0..100 {
        let seq = STAGE_SEQ.fetch_add(1, Ordering::Relaxed);
        let cand = root.join(format!(
            ".tmp-{}-{}-{}-{}",
            prefix,
            now_millis(),
            std::process::id(),
            seq
        ));
        match fs::create_dir(&cand) {
            Ok(()) => return Ok(cand),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("无法创建导入临时目录".to_string())
}

pub fn import_from_folder(root: &Path, src_dir: &Path) -> Result<CharacterEntry, String> {
    if !src_dir.is_dir() {
        return Err("所选路径不是有效文件夹".to_string());
    }
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let staged = unique_stage_dir(root, "import")?;
    let res = (|| {
        copy_dir_filtered(src_dir, &staged)?;
        let fallback = src_dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("character");
        finalize_staged_import(root, &staged, fallback)
    })();
    if res.is_err() {
        let _ = fs::remove_dir_all(&staged);
    }
    res
}

fn unwrap_single_root(staged: &Path) -> PathBuf {
    const MAX_UNWRAP_DEPTH: usize = 3;
    let mut cur = staged.to_path_buf();
    for _ in 0..MAX_UNWRAP_DEPTH {
        if cur.join("character.json").exists() {
            return cur;
        }
        let Ok(rd) = fs::read_dir(&cur) else {
            return cur;
        };
        let mut dirs = Vec::new();
        let mut files = 0usize;
        for e in rd.flatten() {
            let p = e.path();
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if name.starts_with('.') || name == "__MACOSX" {
                    continue;
                }
            }
            if p.is_dir() {
                dirs.push(p);
            } else {
                files += 1;
            }
        }
        if files == 0 && dirs.len() == 1 {
            cur = dirs.remove(0);
        } else {
            return cur;
        }
    }
    cur
}

pub fn import_from_zip(root: &Path, zip_path: &Path) -> Result<CharacterEntry, String> {
    if !zip_path.is_file() {
        return Err("所选 ZIP 文件不存在".to_string());
    }
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let file = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("无法打开 ZIP: {}", e))?;
    if archive.len() > MAX_ZIP_FILES {
        return Err(format!("ZIP 文件数量过多（上限 {}）", MAX_ZIP_FILES));
    }

    let staged = unique_stage_dir(root, "zip")?;

    let res = (|| {
        let mut total_bytes: u64 = 0;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            if entry.is_symlink() {
                continue;
            }
            let Some(enclosed) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
                continue;
            };
            let first = enclosed.components().next();
            if matches!(first, Some(Component::Normal(os)) if os.to_str() == Some("__MACOSX")) {
                continue;
            }
            if enclosed.components().any(|comp| match comp {
                Component::Normal(os) => os
                    .to_str()
                    .map(|s| s.contains(':') || is_win_device_name(s))
                    .unwrap_or(true),
                _ => true,
            }) {
                continue;
            }
            if entry.is_dir() {
                continue;
            }
            let out_path = staged.join(&enclosed);
            if !has_allowed_ext(&out_path, ALLOWED_EXTS) {
                continue;
            }
            if total_bytes.saturating_add(entry.size()) > MAX_ZIP_BYTES {
                return Err("ZIP 解压体积超过 200MB 上限".to_string());
            }
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let remaining = MAX_ZIP_BYTES.saturating_sub(total_bytes);
            let mut out_file = fs::File::create(&out_path).map_err(|e| e.to_string())?;
            let mut limited = (&mut entry).take(remaining.saturating_add(1));
            let written = io::copy(&mut limited, &mut out_file).map_err(|e| e.to_string())?;
            if written > remaining {
                return Err("ZIP 解压体积超过 200MB 上限".to_string());
            }
            total_bytes = total_bytes.saturating_add(written);
        }
        let inner = unwrap_single_root(&staged);
        let fallback = zip_path
            .file_stem()
            .and_then(|n| n.to_str())
            .unwrap_or("character");
        finalize_staged_import(root, &inner, fallback)
    })();

    let _ = fs::remove_dir_all(&staged);
    res
}

fn picked_action_paths() -> &'static Mutex<HashSet<PathBuf>> {
    static SET: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

const MAX_PICKED_ACTION_PATHS: usize = 512;

pub fn allow_picked_action_path(path: &Path) {
    if let Ok(can) = path.canonicalize() {
        if let Ok(mut set) = picked_action_paths().lock() {
            if set.len() >= MAX_PICKED_ACTION_PATHS && !set.contains(&can) {
                set.clear();
            }
            set.insert(can);
        }
    }
}

fn is_allowed_picked_action_path(path: &Path) -> bool {
    let Ok(can) = path.canonicalize() else {
        return false;
    };
    picked_action_paths()
        .lock()
        .map(|set| set.contains(&can))
        .unwrap_or(false)
}

fn copy_asset_into_actions(char_dir: &Path, src: &Path, hint: &str) -> Result<String, String> {
    let meta = fs::symlink_metadata(src).map_err(|_| format!("图片文件不存在: {}", src.display()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("图片文件无效或不支持符号链接".to_string());
    }
    if !has_allowed_ext(src, IMAGE_EXTS) {
        return Err("仅支持 PNG / GIF / WebP / JPG 图片".to_string());
    }
    let actions_dir = char_dir.join("actions");
    fs::create_dir_all(&actions_dir).map_err(|e| e.to_string())?;

    // 若文件本身就在当前角色目录下，直接返回相对路径
    if let (Ok(base_can), Ok(src_can)) = (char_dir.canonicalize(), src.canonicalize()) {
        if let Ok(rel) = src_can.strip_prefix(&base_can) {
            return Ok(rel.to_string_lossy().replace('\\', "/"));
        }
    }
    if !is_allowed_picked_action_path(src) {
        return Err("仅允许复制通过文件选择器选中的图片".to_string());
    }

    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let stem = sanitize_id(
        src.file_stem().and_then(|s| s.to_str()).unwrap_or(hint),
        hint,
    );
    let mut candidate = format!("{}.{}", stem, ext);
    let mut n = 2;
    while actions_dir.join(&candidate).exists() {
        candidate = format!("{}_{}.{}", stem, n, ext);
        n += 1;
    }
    fs::copy(src, actions_dir.join(&candidate)).map_err(|e| e.to_string())?;
    Ok(format!("actions/{}", candidate))
}

pub fn create_blank_character(
    root: &Path,
    name: &str,
    image_paths: Vec<PathBuf>,
) -> Result<CharacterEntry, String> {
    if image_paths.is_empty() {
        return Err("请至少选择一张角色图片".to_string());
    }
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let char_id = unique_id(root, name);
    let (resolved_name, name_changed) = unique_display_name(root, name, None);
    let char_dir = root.join(&char_id);
    let res = (|| {
        fs::create_dir_all(char_dir.join("actions")).map_err(|e| e.to_string())?;
        for (i, p) in image_paths.iter().enumerate() {
            let hint = if i == 0 { "idle" } else { "pose" };
            copy_asset_into_actions(&char_dir, p, hint)?;
        }
        let mut manifest = auto_generate_manifest(&char_dir, &char_id, &resolved_name)?;
        // 新建角色默认附带内置「白内·光脚」版的三个基础动作（拎起拖拽/抛出飞行/落地翻滚）到动作列表末尾
        append_default_base_actions(&char_dir, &mut manifest)?;
        if let Some(obj) = manifest.as_object_mut() {
            obj.remove("builtin");
        }
        atomic_write_json(&char_dir.join("character.json"), &manifest)?;
        let rev = monotonic_rev_for(&char_id, now_millis(), true);
        let notice = if name_changed {
            Some(format!("名称冲突，已自动重命名为「{}」", resolved_name))
        } else {
            None
        };
        Ok(read_entry_with_rev(&char_dir, &char_id, Some(rev), notice))
    })();
    if res.is_err() {
        let _ = fs::remove_dir_all(&char_dir);
    }
    res
}

fn append_default_base_actions(
    char_dir: &Path,
    manifest: &mut serde_json::Value,
) -> Result<(), String> {
    // 三个基础动作直接读取当前内置角色「白内 · 光脚」版的动作数据
    // （含微动等全部参数），不再另行内置一份硬编码参数：
    // 参数解析自内置清单 src/assets/character.json 中光脚变体的
    // 有效设定（skinOverrides 扁平化），图片字节取同一变体素材。
    const BUILTIN_MANIFEST: &str = include_str!("../../src/assets/character.json");
    const STRUGGLE_WEBP: &[u8] = include_bytes!("../../src/assets/summer/S_barefoot/struggle.webp");
    const FALL_WEBP: &[u8] = include_bytes!("../../src/assets/summer/S_barefoot/fall.webp");
    const TUMBLE_WEBP: &[u8] = include_bytes!("../../src/assets/summer/S_barefoot/tumble.webp");
    let builtin: serde_json::Value =
        serde_json::from_str(BUILTIN_MANIFEST).map_err(|e| e.to_string())?;

    let actions_dir = char_dir.join("actions");
    fs::create_dir_all(&actions_dir).map_err(|e| e.to_string())?;

    let mut used: HashSet<String> = HashSet::new();
    if let Some(arr) = manifest.get("actions").and_then(|v| v.as_array()) {
        for a in arr {
            if let Some(id) = a.get("id").and_then(|v| v.as_str()) {
                used.insert(id.to_ascii_lowercase());
            }
        }
    }
    let mut alloc_id = |desired: &str| -> String {
        if used.insert(desired.to_ascii_lowercase()) {
            return desired.to_string();
        }
        for n in 2..=999 {
            let cand = format!("{}_{}", desired, n);
            if used.insert(cand.to_ascii_lowercase()) {
                return cand;
            }
        }
        format!("{}_{}", desired, now_millis())
    };

    for (slot, bytes) in [
        ("drag", STRUGGLE_WEBP),
        ("throwFly", FALL_WEBP),
        ("throwLand", TUMBLE_WEBP),
    ] {
        let Some(act_id) = builtin
            .get("bindings")
            .and_then(|b| b.get(slot))
            .and_then(|v| v.as_str())
        else {
            continue;
        };
        let Some(src_act) = builtin
            .get("actions")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|a| a.get("id").and_then(|v| v.as_str()) == Some(act_id))
            })
        else {
            continue;
        };
        let mut act = derive_barefoot_base_action(src_act);
        let fname = format!("base_{}.webp", act_id);
        fs::write(actions_dir.join(&fname), bytes).map_err(|e| e.to_string())?;
        let aid = alloc_id(act_id);
        if let Some(obj) = act.as_object_mut() {
            obj.insert("id".to_string(), serde_json::Value::String(aid.clone()));
            if let Some(frames) = obj.get_mut("frames").and_then(|v| v.as_array_mut()) {
                for (i, f) in frames.iter_mut().enumerate() {
                    if let Some(fo) = f.as_object_mut() {
                        let file = if i == 0 {
                            format!("actions/{}", fname)
                        } else {
                            format!("actions/base_{}_{}.webp", act_id, i + 1)
                        };
                        fo.insert("file".to_string(), serde_json::Value::String(file));
                    }
                }
            }
        }
        if let Some(arr) = manifest.get_mut("actions").and_then(|v| v.as_array_mut()) {
            arr.push(act);
        }
        if let Some(b) = manifest.get_mut("bindings").and_then(|v| v.as_object_mut()) {
            b.insert(slot.to_string(), serde_json::Value::String(aid));
        }
    }
    Ok(())
}

// 把内置动作在「白内 · 光脚」变体下的有效参数扁平化为单变体动作，
// 口径与前端 deriveBuiltinBarefootBaseActions 一致：
// skinOverrides[summer_barefoot] 覆盖帧锚点/抓点/微动/眨眼，
// 其余字段（标签/类别/停留/帧时长等）直接沿用内置动作。
fn derive_barefoot_base_action(src_act: &serde_json::Value) -> serde_json::Value {
    let ov = src_act
        .get("skinOverrides")
        .and_then(|v| v.get("summer_barefoot"));
    let mut frames: Vec<serde_json::Value> = Vec::new();
    if let Some(arr) = src_act.get("frames").and_then(|v| v.as_array()) {
        for (i, f) in arr.iter().enumerate() {
            let mut frame = f.clone();
            let frame_ov = if i == 0 {
                ov
            } else {
                ov.and_then(|o| o.get("frames"))
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.get(i))
            };
            if let (Some(fo), Some(oo)) = (frame.as_object_mut(), frame_ov.and_then(|v| v.as_object())) {
                for k in [
                    "file", "ax", "ay", "s", "rot", "flipX", "flipY", "dur", "refSize",
                    "noLegacyRef", "proxySize",
                ] {
                    if let Some(v) = oo.get(k) {
                        fo.insert(k.to_string(), v.clone());
                    }
                }
            }
            frames.push(frame);
        }
    }
    let mut blink = src_act
        .get("blink")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({ "mode": "off" }));
    if let Some(ov_blink) = ov.and_then(|o| o.get("blink")).and_then(|v| v.as_object()) {
        if let Some(bo) = blink.as_object_mut() {
            for (k, v) in ov_blink {
                bo.insert(k.clone(), v.clone());
            }
        }
    }
    if let Some(bo) = blink.as_object_mut() {
        bo.remove("userEdited");
        let mode = bo.get("mode").and_then(|v| v.as_str()).unwrap_or("");
        if mode == "off" || mode == "none" {
            for k in ["eyeFixed", "eyeCoarse", "eyeFixedList", "eyeCoarseList", "frameKeys"] {
                bo.remove(k);
            }
        }
    }
    let mut effects = src_act
        .get("effects")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    if let Some(micro) = ov.and_then(|o| o.get("microMotion")) {
        if let Some(eo) = effects.as_object_mut() {
            eo.insert("microMotion".to_string(), micro.clone());
        }
    }
    let grab = match ov.and_then(|o| o.get("grabPoint")) {
        Some(g) => g.clone(),
        None => src_act
            .get("grabPoint")
            .cloned()
            .unwrap_or(serde_json::Value::Null),
    };
    let projectile = match ov.and_then(|o| o.get("projectile")) {
        Some(p) => p.clone(),
        None => src_act
            .get("projectile")
            .cloned()
            .unwrap_or(serde_json::Value::Null),
    };
    serde_json::json!({
        "id": src_act.get("id").cloned().unwrap_or(serde_json::Value::Null),
        "label": src_act.get("label").cloned().unwrap_or(serde_json::Value::Null),
        "category": src_act.get("category").cloned().unwrap_or_else(|| serde_json::json!("trigger")),
        "playback": src_act.get("playback").cloned().unwrap_or_else(|| serde_json::json!("loop")),
        "frameDur": src_act.get("frameDur").cloned().unwrap_or_else(|| serde_json::json!(0.24)),
        "dwell": src_act.get("dwell").cloned().unwrap_or_else(|| serde_json::json!([8, 20])),
        "frames": frames,
        "grabPoint": grab,
        "blink": blink,
        "projectile": projectile,
        "effects": effects,
        "userEdited": true
    })
}

fn sanitize_rel_asset_input(raw: &str) -> Result<String, String> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.starts_with('/') || normalized.contains(':') {
        return Err("非法相对素材路径".to_string());
    }
    let mut segs = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || is_win_device_name(seg) {
            return Err("非法相对素材路径".to_string());
        }
        segs.push(seg);
    }
    if segs.is_empty() {
        return Err("素材路径不能为空".to_string());
    }
    Ok(segs.join("/"))
}

pub fn upsert_action(
    root: &Path,
    char_id: &str,
    mut action: serde_json::Value,
    frame_sources: Vec<String>,
    closed_source: Option<String>,
    projectile_source: Option<String>,
    bindings_patch: Option<HashMap<String, bool>>,
) -> Result<CharacterEntry, String> {
    if !is_valid_id(char_id) || is_non_builtin_reserved_id(char_id) {
        return Err("非法角色 ID".to_string());
    }
    let lock = char_lock(char_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let char_dir = root.join(char_id);
    let manifest_path = char_dir.join("character.json");
    let raw = fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
    let mut manifest: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| e.to_string())?;

    let act_id = sanitize_id(
        action
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("action"),
        "action",
    );
    if let Some(obj) = action.as_object_mut() {
        obj.insert("id".to_string(), serde_json::Value::String(act_id.clone()));
    }

    // 处理帧图片路径：外部绝对路径拷入 actions/，已有相对路径校验并保留
    if !frame_sources.is_empty() {
        let old_frames = action
            .get("frames")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut new_frames = Vec::with_capacity(frame_sources.len());
        for (idx, src_str) in frame_sources.iter().enumerate() {
            let mut fobj = old_frames
                .get(idx)
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            let p = Path::new(src_str);
            let rel = if p.is_absolute() {
                copy_asset_into_actions(&char_dir, p, &format!("{}_{}", act_id, idx + 1))?
            } else {
                sanitize_rel_asset_input(src_str)?
            };
            fobj.insert("file".to_string(), serde_json::Value::String(rel));
            new_frames.push(serde_json::Value::Object(fobj));
        }
        if let Some(obj) = action.as_object_mut() {
            obj.insert("frames".to_string(), serde_json::Value::Array(new_frames));
        }
    }

    if let Some(cs) = closed_source.filter(|s| !s.trim().is_empty()) {
        let p = Path::new(&cs);
        let rel = if p.is_absolute() {
            copy_asset_into_actions(&char_dir, p, &format!("{}_closed", act_id))?
        } else {
            sanitize_rel_asset_input(&cs)?
        };
        // 合并进现有 blink（保留 eyeFixed 等角色助手字段），不整对象替换；
        // 闭眼帧写在 skinOverrides 槽位时同步该槽位的路径为拷入后的相对路径
        let mut blink = action
            .get("blink")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        blink.insert("mode".to_string(), serde_json::json!("frame"));
        blink.insert(
            "closedFile".to_string(),
            serde_json::Value::String(rel.clone()),
        );
        action["blink"] = serde_json::Value::Object(blink);
        if let Some(ovs) = action
            .get_mut("skinOverrides")
            .and_then(|v| v.as_object_mut())
        {
            for ov in ovs.values_mut() {
                if let Some(b) = ov.get_mut("blink").and_then(|v| v.as_object_mut()) {
                    if b.get("closedFile").and_then(|v| v.as_str()) == Some(cs.as_str()) {
                        b.insert(
                            "closedFile".to_string(),
                            serde_json::Value::String(rel.clone()),
                        );
                    }
                }
            }
        }
    }

    if let Some(ps) = projectile_source.filter(|s| !s.trim().is_empty()) {
        let p = Path::new(&ps);
        let rel = if p.is_absolute() {
            copy_asset_into_actions(&char_dir, p, &format!("{}_fly", act_id))?
        } else {
            sanitize_rel_asset_input(&ps)?
        };
        let mut proj = action
            .get("projectile")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        proj.insert("file".to_string(), serde_json::Value::String(rel.clone()));
        proj.entry("launchFrame".to_string())
            .or_insert_with(|| serde_json::json!(0));
        proj.entry("origin".to_string())
            .or_insert_with(|| serde_json::json!([0.3, 0.3]));
        action["projectile"] = serde_json::Value::Object(proj);
        if let Some(ovs) = action
            .get_mut("skinOverrides")
            .and_then(|v| v.as_object_mut())
        {
            for ov in ovs.values_mut() {
                if let Some(pr) = ov.get_mut("projectile").and_then(|v| v.as_object_mut()) {
                    if pr.get("file").and_then(|v| v.as_str()) == Some(ps.as_str()) {
                        pr.insert(
                            "file".to_string(),
                            serde_json::Value::String(rel.clone()),
                        );
                    }
                }
            }
        }
    }

    let arr = manifest
        .get_mut("actions")
        .and_then(|v| v.as_array_mut())
        .ok_or_else(|| "manifest 缺少 actions 数组".to_string())?;
    if let Some(pos) = arr
        .iter()
        .position(|a| a.get("id").and_then(|v| v.as_str()) == Some(act_id.as_str()))
    {
        arr[pos] = action;
    } else {
        arr.push(action);
    }

    // 默认待机绑定须与 defaultAction 同步（与角色助手口径一致）：
    // normalize 优先读 defaultAction，只写 bindings.default 会不生效
    if let Some(patch) = &bindings_patch {
        match patch.get("default") {
            Some(true) => {
                manifest["defaultAction"] = serde_json::Value::String(act_id.clone());
            }
            Some(false) => {
                if manifest.get("defaultAction").and_then(|v| v.as_str())
                    == Some(act_id.as_str())
                {
                    if let Some(obj) = manifest.as_object_mut() {
                        obj.remove("defaultAction");
                    }
                }
            }
            None => {}
        }
    }
    if let Some(patch) = bindings_patch {
        if !manifest.get("bindings").map(|v| v.is_object()).unwrap_or(false) {
            manifest["bindings"] = serde_json::json!({});
        }
        if let Some(bmap) = manifest.get_mut("bindings").and_then(|v| v.as_object_mut()) {
            for (slot, bound) in patch {
                if bound {
                    bmap.insert(slot, serde_json::Value::String(act_id.clone()));
                } else if bmap.get(&slot).and_then(|v| v.as_str()) == Some(act_id.as_str()) {
                    bmap.remove(&slot);
                }
            }
        }
    }

    if let Some(obj) = manifest.as_object_mut() {
        obj.remove("builtin");
    }
    atomic_write_json(&manifest_path, &manifest)?;
    let rev = monotonic_rev_for(char_id, now_millis(), true);
    Ok(read_entry_with_rev(&char_dir, char_id, Some(rev), None))
}

pub fn delete_action(
    root: &Path,
    char_id: &str,
    action_id: &str,
) -> Result<CharacterEntry, String> {
    if !is_valid_id(char_id) || is_non_builtin_reserved_id(char_id) {
        return Err("非法角色 ID".to_string());
    }
    let lock = char_lock(char_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let char_dir = root.join(char_id);
    let manifest_path = char_dir.join("character.json");
    let raw = fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
    let mut manifest: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| e.to_string())?;

    let arr = manifest
        .get_mut("actions")
        .and_then(|v| v.as_array_mut())
        .ok_or_else(|| "manifest 缺少 actions 数组".to_string())?;
    if arr.len() <= 1 {
        return Err("至少需要保留一个动作".to_string());
    }
    arr.retain(|a| a.get("id").and_then(|v| v.as_str()) != Some(action_id));

    if let Some(bmap) = manifest.get_mut("bindings").and_then(|v| v.as_object_mut()) {
        let keys: Vec<String> = bmap
            .iter()
            .filter_map(|(k, v)| {
                if v.as_str() == Some(action_id) {
                    Some(k.clone())
                } else {
                    None
                }
            })
            .collect();
        for k in keys {
            bmap.remove(&k);
        }
    }

    if let Some(obj) = manifest.as_object_mut() {
        obj.remove("builtin");
    }
    atomic_write_json(&manifest_path, &manifest)?;
    let rev = monotonic_rev_for(char_id, now_millis(), true);
    Ok(read_entry_with_rev(&char_dir, char_id, Some(rev), None))
}

pub fn rename_character(
    root: &Path,
    char_id: &str,
    new_name: &str,
) -> Result<CharacterEntry, String> {
    if !is_valid_id(char_id) || is_reserved_id(char_id) {
        return Err("内置角色不可重命名".to_string());
    }
    let lock = char_lock(char_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err("角色名称不能为空".to_string());
    }
    if is_reserved_name(trimmed) {
        return Err("不能与内置角色“大壮”重名，请使用其他名称".to_string());
    }
    let taken = collect_existing_names(root, Some(char_id));
    if taken.contains(&trimmed.to_ascii_lowercase()) {
        return Err(format!("已存在名为“{}”的角色，请使用其他名称", trimmed));
    }
    let char_dir = root.join(char_id);
    let manifest_path = char_dir.join("character.json");
    let raw = fs::read_to_string(&manifest_path).map_err(|_| "目标角色不存在".to_string())?;
    let mut manifest: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    if let Some(obj) = manifest.as_object_mut() {
        obj.remove("builtin");
        obj.insert("id".to_string(), serde_json::Value::String(char_id.to_string()));
        obj.insert("name".to_string(), serde_json::Value::String(trimmed.to_string()));
    }
    atomic_write_json(&manifest_path, &manifest)?;
    let rev = monotonic_rev_for(char_id, now_millis(), true);
    Ok(read_entry_with_rev(&char_dir, char_id, Some(rev), None))
}

pub fn save_manifest(
    root: &Path,
    char_id: &str,
    mut manifest: serde_json::Value,
) -> Result<CharacterEntry, String> {
    if !is_valid_id(char_id) || is_non_builtin_reserved_id(char_id) {
        return Err("非法角色 ID".to_string());
    }
    let lock = char_lock(char_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let char_dir = root.join(char_id);
    fs::create_dir_all(&char_dir).map_err(|e| e.to_string())?;
    if let Some(obj) = manifest.as_object_mut() {
        obj.remove("builtin");
        obj.insert("id".to_string(), serde_json::Value::String(char_id.to_string()));
    }
    atomic_write_json(&char_dir.join("character.json"), &manifest)?;
    let rev = monotonic_rev_for(char_id, now_millis(), true);
    Ok(read_entry_with_rev(&char_dir, char_id, Some(rev), None))
}

fn validate_rel_image_path(rel_path: &str) -> Result<PathBuf, String> {
    let mut clean_rel = PathBuf::new();
    for seg in rel_path.replace('\\', "/").split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') || is_win_device_name(seg) {
            return Err("非法素材路径".to_string());
        }
        clean_rel.push(seg);
    }
    if clean_rel.as_os_str().is_empty() || !has_allowed_ext(&clean_rel, IMAGE_EXTS) {
        return Err("仅支持 PNG / GIF / WebP / JPG 图片路径".to_string());
    }
    Ok(clean_rel)
}

pub fn save_asset_bytes(
    root: &Path,
    char_id: &str,
    rel_path: &str,
    bytes: &[u8],
) -> Result<CharacterEntry, String> {
    if !is_valid_id(char_id) || is_non_builtin_reserved_id(char_id) {
        return Err("非法角色 ID".to_string());
    }
    if bytes.is_empty() || bytes.len() > 32 * 1024 * 1024 {
        return Err("素材体积超出限制（最大 32MB）".to_string());
    }
    let lock = char_lock(char_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let raw_char_dir = root.join(char_id);
    fs::create_dir_all(&raw_char_dir).map_err(|e| e.to_string())?;
    let base = raw_char_dir
        .canonicalize()
        .map_err(|_| "目标角色目录不存在".to_string())?;
    let clean_rel = validate_rel_image_path(rel_path)?;
    let target = base.join(&clean_rel);
    // 逐段建目录并在每段后校验未越界：父目录是 symlink 时不在外部建目录
    if let Some(parent) = target.parent() {
        let mut cur = base.clone();
        if let Ok(rel_parent) = parent.strip_prefix(&base) {
            for seg in rel_parent.components() {
                cur.push(seg.as_os_str());
                if fs::symlink_metadata(&cur)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false)
                {
                    return Err("素材路径含符号链接，已拒绝".to_string());
                }
                fs::create_dir_all(&cur).map_err(|e| e.to_string())?;
                let can = cur.canonicalize().map_err(|e| e.to_string())?;
                if !can.starts_with(&base) {
                    return Err("路径越界被拦截".to_string());
                }
            }
        }
    }
    if fs::symlink_metadata(&target)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err("素材目标是符号链接，已拒绝".to_string());
    }
    let fname = target.file_name().and_then(|n| n.to_str()).unwrap_or("asset");
    let seq = WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = target.with_file_name(format!(".{}.tmp.{}.{}", fname, std::process::id(), seq));
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    if fs::rename(&tmp, &target).is_err() {
        let _ = fs::remove_file(&target);
        if let Err(e) = fs::rename(&tmp, &target) {
            let _ = fs::remove_file(&tmp);
            return Err(e.to_string());
        }
    }
    let rev = monotonic_rev_for(char_id, now_millis(), true);
    Ok(read_entry_with_rev(&base, char_id, Some(rev), None))
}

pub fn delete_asset(
    root: &Path,
    char_id: &str,
    rel_path: &str,
) -> Result<CharacterEntry, String> {
    if !is_valid_id(char_id) || is_non_builtin_reserved_id(char_id) {
        return Err("非法角色 ID".to_string());
    }
    let lock = char_lock(char_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let raw_char_dir = root.join(char_id);
    let Ok(base) = raw_char_dir.canonicalize() else {
        return Err("目标角色目录不存在".to_string());
    };
    let clean_rel = validate_rel_image_path(rel_path)?;
    let link = base.join(&clean_rel);
    if fs::symlink_metadata(&link)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err("素材目标是符号链接，已拒绝".to_string());
    }
    if let Ok(target) = link.canonicalize() {
        if !target.starts_with(&base) {
            return Err("路径越界被拦截".to_string());
        }
        if target.is_file() {
            let _ = fs::remove_file(&target);
        }
    }
    let rev = monotonic_rev_for(char_id, now_millis(), true);
    Ok(read_entry_with_rev(&base, char_id, Some(rev), None))
}

pub fn delete_character(root: &Path, char_id: &str) -> Result<(), String> {
    if !is_valid_id(char_id) || char_id.eq_ignore_ascii_case(RESERVED_ID) {
        return Err("内置角色不可删除".to_string());
    }
    let lock = char_lock(char_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    remove_character_dir_checked(root, char_id)
}

/// 清除原装大壮的本地覆盖目录，使其恢复为安装包自带的默认参数与素材
pub fn reset_builtin_character(root: &Path) -> Result<(), String> {
    let lock = char_lock(RESERVED_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let link = root.join(RESERVED_ID);
    if fs::symlink_metadata(&link).is_err() {
        return Ok(());
    }
    remove_character_dir_checked(root, RESERVED_ID)?;
    let _ = monotonic_rev_for(RESERVED_ID, now_millis(), true);
    Ok(())
}

fn remove_character_dir_checked(root: &Path, char_id: &str) -> Result<(), String> {
    let Ok(base) = root.canonicalize() else {
        return Err("角色目录不存在".to_string());
    };
    let link = base.join(char_id);
    if fs::symlink_metadata(&link)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        // char 目录是 symlink 时只删链接本身，不能顺着删掉指向的另一个角色
        #[cfg(windows)]
        let res = fs::remove_dir(&link).or_else(|_| fs::remove_file(&link));
        #[cfg(not(windows))]
        let res = fs::remove_file(&link);
        return res.map_err(|e| e.to_string());
    }
    let Ok(target) = link.canonicalize() else {
        return Err("目标角色不存在".to_string());
    };
    if !target.starts_with(&base) || target == base {
        return Err("非法目录".to_string());
    }
    fs::remove_dir_all(&target).map_err(|e| e.to_string())
}

pub fn open_dir_in_os(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
