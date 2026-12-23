use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

static CONFIG_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn lock_config() -> std::sync::MutexGuard<'static, ()> {
    CONFIG_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{FEFF}').unwrap_or(s)
}

fn fallback_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(dir) = std::env::var("APPDATA") {
            return PathBuf::from(dir).join("DaZhuang").join("pet.ini");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library/Application Support/DaZhuang")
                .join("pet.ini");
        }
    }
    PathBuf::from("pet.ini")
}

fn file_writable(path: &Path) -> bool {
    if std::fs::metadata(path).map(|m| m.permissions().readonly()).unwrap_or(true) {
        return false;
    }
    // append 打开不截断内容，只验证真的能写（只读属性/杀软拦截都能测出来）
    std::fs::OpenOptions::new().append(true).open(path).is_ok()
}

/// 配置位置：优先使用 exe 同目录的 pet.ini（绿色可迁移），不可写时回退到用户配置目录。
/// 已有 pet.ini 但只读/不可写时同样回退，并把旧内容迁一份过去，避免设置静默丢失。
pub fn resolve() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("pet.ini");
            if candidate.exists() {
                if file_writable(&candidate) {
                    return candidate;
                }
                let fb = fallback_path();
                if fb != candidate && !fb.exists() {
                    if let Some(parent) = fb.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    if let Ok(bytes) = std::fs::read(&candidate) {
                        let _ = std::fs::write(&fb, bytes);
                    }
                }
                return fb;
            }
            let probe = dir.join(".dazhuang_write_test");
            if std::fs::write(&probe, b"1").is_ok() {
                let _ = std::fs::remove_file(&probe);
                return candidate;
            }
        }
    }
    fallback_path()
}

pub fn read(path: &Path) -> String {
    let _guard = lock_config();
    std::fs::read_to_string(path)
        .map(|s| strip_bom(&s).to_string())
        .unwrap_or_default()
}

/// 把旧 ini 里新文本没有的 section/key 原样保留下来（update_url 等隐藏键、
/// 用户手工加的未知键），前端序列化只写已知键，保存一次不能把它们抹掉。
fn merge_unknown(old: &str, new: &str) -> String {
    fn parse(text: &str) -> Vec<(String, Option<String>, String)> {
        // (section, key, 原始行)；key 为 None 表示 section 头/注释/空行
        let mut cur = String::new();
        let mut out = Vec::new();
        for raw in strip_bom(text).lines() {
            let line = raw.trim();
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                cur = line[1..line.len() - 1].trim().to_string();
                out.push((cur.clone(), None, raw.to_string()));
                continue;
            }
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                out.push((cur.clone(), None, raw.to_string()));
                continue;
            }
            match line.find('=') {
                Some(i) => out.push((
                    cur.clone(),
                    Some(line[..i].trim().to_ascii_lowercase()),
                    raw.to_string(),
                )),
                None => out.push((cur.clone(), None, raw.to_string())),
            }
        }
        out
    }

    let new_rows = parse(new);
    let new_keys: HashSet<(String, String)> = new_rows
        .iter()
        .filter_map(|(s, k, _)| k.clone().map(|k| (s.clone(), k)))
        .collect();
    let new_sections: HashSet<String> = new_rows.iter().map(|(s, _, _)| s.clone()).collect();

    // 动态 section（提醒 rN、圆环 ring/ringN、角色 char:*、实例 inst:*）
    // 由前端全量序列化，缺席/缺键就是已删除，不能保留未知键否则删掉的会复活；
    // 只保留静态段与用户自加段的未知键（如 [pet] update_url）
    fn is_dynamic(section: &str) -> bool {
        section == "ring"
            || section.starts_with("char:")
            || section.starts_with("inst:")
            || (section.len() > 1
                && (section.starts_with('r') || section.starts_with("ring"))
                && section
                    .trim_start_matches("ring")
                    .trim_start_matches('r')
                    .chars()
                    .all(|c| c.is_ascii_digit())
                && section.chars().any(|c| c.is_ascii_digit()))
    }
    // 旧文本中未知键按 section 分组（保持原顺序）
    let mut unknown: Vec<(String, Vec<String>)> = Vec::new();
    for (section, key, raw) in parse(old) {
        let Some(key) = key else { continue };
        if is_dynamic(&section) {
            continue;
        }
        if new_keys.contains(&(section.clone(), key)) {
            continue;
        }
        match unknown.iter_mut().find(|(s, _)| *s == section) {
            Some((_, lines)) => lines.push(raw),
            None => unknown.push((section, vec![raw])),
        }
    }
    if unknown.is_empty() {
        return new.to_string();
    }

    let mut lines: Vec<String> = new.lines().map(|l| l.to_string()).collect();
    for (section, extra) in unknown {
        if section.is_empty() {
            // 无 section 的键放回文件头
            for (i, l) in extra.into_iter().enumerate() {
                lines.insert(i, l);
            }
            continue;
        }
        if !new_sections.contains(&section) {
            if !lines.is_empty() && !lines.last().map(|l| l.trim().is_empty()).unwrap_or(true) {
                lines.push(String::new());
            }
            lines.push(format!("[{}]", section));
            lines.extend(extra);
            continue;
        }
        // 插到该 section 末尾（下一个 section 头之前）
        let mut cur = String::new();
        let mut insert_at = lines.len();
        for (i, raw) in lines.iter().enumerate() {
            let line = raw.trim();
            if line.starts_with('[') && line.ends_with(']') && line.len() >= 2 {
                let name = line[1..line.len() - 1].trim().to_string();
                if cur == section {
                    insert_at = i;
                    break;
                }
                cur = name;
            }
        }
        for (i, l) in extra.into_iter().enumerate() {
            lines.insert(insert_at + i, l);
        }
    }
    let mut out = lines.join("\n");
    out.push('\n');
    out
}

pub fn write(path: &Path, text: &str) -> Result<(), String> {
    let _guard = lock_config();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建配置目录失败: {}", e))?;
    }
    let old = std::fs::read_to_string(path)
        .map(|s| strip_bom(&s).to_string())
        .unwrap_or_default();
    // 保险：旧文件明明有内容却丢了 [pet] 段（被别的程序截断 / 写坏），
    // 先留一份备份再覆盖，避免用户设置被默认值无声抹掉
    if !old.is_empty() {
        let old_has_pet = old.lines().any(|l| l.trim() == "[pet]");
        if !old_has_pet && old.trim().len() > 40 {
            let _ = std::fs::write(path.with_extension("ini.bak"), &old);
        }
    }
    let merged = merge_unknown(&old, strip_bom(text));
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("ini.tmp.{}.{}", std::process::id(), seq));
    std::fs::write(&tmp, merged.as_bytes()).map_err(|e| format!("写入配置失败: {}", e))?;
    let mut renamed = false;
    for attempt in 0..3 {
        if std::fs::rename(&tmp, path).is_ok() {
            renamed = true;
            break;
        }
        if attempt < 2 {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }
    if !renamed {
        // Windows 上目标被杀软/索引临时占用时退回直接覆盖
        let res = std::fs::write(path, merged.as_bytes());
        let _ = std::fs::remove_file(&tmp);
        res.map_err(|e| format!("写入配置失败: {}", e))?;
    }
    Ok(())
}

/// 从 ini 文本里取某个小节的键值
pub fn ini_get(text: &str, section: &str, key: &str) -> Option<String> {
    let mut cur = String::new();
    for raw in strip_bom(text).lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            cur = line[1..line.len() - 1].trim().to_string();
            continue;
        }
        if cur != section {
            continue;
        }
        if let Some(i) = line.find('=') {
            if line[..i].trim() == key {
                return Some(line[i + 1..].trim().to_string());
            }
        }
    }
    None
}

/// 在 ini 文本指定小节写入键值：已有键原地替换，缺失键追加到小节末尾，
/// 小节不存在则新建。保留其余行与顺序不变。
pub fn ini_set(text: &str, section: &str, key: &str, value: &str) -> String {
    let clean = value.replace(['\r', '\n'], " ");
    let mut lines: Vec<String> = strip_bom(text).lines().map(|l| l.to_string()).collect();
    let mut cur = String::new();
    let mut section_start: Option<usize> = None;
    let mut section_end = lines.len();
    for (i, raw) in lines.iter().enumerate() {
        let line = raw.trim();
        if line.starts_with('[') && line.ends_with(']') {
            if section_start.is_some() {
                section_end = i;
                break;
            }
            cur = line[1..line.len() - 1].trim().to_string();
            if cur == section {
                section_start = Some(i);
            }
            continue;
        }
        if section_start.is_some() {
            if let Some(eq) = line.find('=') {
                if line[..eq].trim() == key {
                    lines[i] = format!("{} = {}", key, clean);
                    let mut out = lines.join("\n");
                    out.push('\n');
                    return out;
                }
            }
        }
    }
    match section_start {
        Some(_) => lines.insert(section_end, format!("{} = {}", key, clean)),
        None => {
            if !lines.is_empty() && !lines[lines.len() - 1].trim().is_empty() {
                lines.push(String::new());
            }
            lines.push(format!("[{}]", section));
            lines.push(format!("{} = {}", key, clean));
        }
    }
    let mut out = lines.join("\n");
    out.push('\n');
    out
}
