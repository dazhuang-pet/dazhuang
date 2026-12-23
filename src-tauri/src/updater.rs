use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

static PROXY_CFG: OnceLock<Mutex<(String, String)>> = OnceLock::new();

pub fn set_proxy(mode: String, url: String) {
    let m = match mode.trim().to_ascii_lowercase().as_str() {
        "direct" => "direct".to_string(),
        "custom" => "custom".to_string(),
        _ => "system".to_string(),
    };
    let u = url.trim().to_string();
    let cell = PROXY_CFG.get_or_init(|| Mutex::new(("system".to_string(), String::new())));
    if let Ok(mut g) = cell.lock() {
        *g = (m, u);
    }
}

fn current_proxy() -> (String, String) {
    PROXY_CFG
        .get()
        .and_then(|c| c.lock().ok())
        .map(|g| g.clone())
        .unwrap_or_else(|| ("system".to_string(), String::new()))
}

#[derive(Debug, Clone, Deserialize)]
pub struct Asset {
    pub url: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Manifest {
    pub version: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub pub_date: String,
    #[serde(default)]
    pub platforms: HashMap<String, Asset>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
}

#[derive(Serialize, Clone)]
pub struct Progress {
    pub received: u64,
    pub total: u64,
}

pub fn platform_key() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    return "windows-x86_64";
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    return "windows-aarch64";
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return "darwin-aarch64";
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    return "darwin-x86_64";
    #[cfg(target_os = "android")]
    return "android";
    #[allow(unreachable_code)]
    "unknown"
}

/// 版本拆分：首个 '-' 之前为核心数值段，之后依次解析可选纯数值修订段 `rev`（如 `-5`）
/// 及后续测试/预发布标签（如 `-Dev.21` / `-Dev`）。
fn split_ver(v: &str) -> (Vec<u64>, u64, Vec<String>) {
    let v = v
        .trim()
        .trim_start_matches(['v', 'V'])
        .split('+')
        .next()
        .unwrap_or("");
    let (core_str, rest_opt) = match v.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (v, None),
    };
    let core: Vec<u64> = core_str
        .split('.')
        .filter(|x| !x.is_empty())
        .map(|p| p.parse::<u64>().unwrap_or(0))
        .collect();
    let mut parts: Vec<String> = rest_opt
        .map(|p| {
            p.split(['.', '-'])
                .filter(|x| !x.is_empty())
                .map(|x| x.to_string())
                .collect()
        })
        .unwrap_or_default();
    let rev = if parts.first().and_then(|s| s.parse::<u64>().ok()).is_some() {
        parts.remove(0).parse::<u64>().unwrap_or(0)
    } else {
        0
    };
    (core, rev, parts)
}

pub fn newer(remote: &str, local: &str) -> bool {
    let (ac, arev, ap) = split_ver(remote);
    let (bc, brev, bp) = split_ver(local);
    for i in 0..ac.len().max(bc.len()) {
        let x = *ac.get(i).unwrap_or(&0);
        let y = *bc.get(i).unwrap_or(&0);
        if x != y {
            return x > y;
        }
    }
    if arev != brev {
        return arev > brev;
    }
    // 同 core + rev 下：DeskBoy 的 -Dev / -Dev.XX 是在同基线之上的累加开发版，
    // 因此有 Dev 标签 > 无 Dev 标签（2.3.0-5-Dev.21 > 2.3.0-5），且 Dev.22 > Dev.21 > Dev。
    if ap.is_empty() != bp.is_empty() {
        return !ap.is_empty() && bp.is_empty();
    }
    for i in 0..ap.len().max(bp.len()) {
        match (ap.get(i), bp.get(i)) {
            (None, None) => return false,
            (Some(_), None) => return true,
            (None, Some(_)) => return false,
            (Some(x), Some(y)) => {
                let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
                    (Ok(a), Ok(b)) => a.cmp(&b),
                    (Ok(_), Err(_)) => std::cmp::Ordering::Less,
                    (Err(_), Ok(_)) => std::cmp::Ordering::Greater,
                    (Err(_), Err(_)) => x.to_ascii_lowercase().cmp(&y.to_ascii_lowercase()),
                };
                if ord != std::cmp::Ordering::Equal {
                    return ord == std::cmp::Ordering::Greater;
                }
            }
        }
    }
    false
}

fn strict_https_client(timeout: Duration) -> Result<reqwest::blocking::Client, String> {
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 10 {
            return attempt.error("重定向次数过多");
        }
        if attempt.url().scheme() != "https" {
            return attempt.error("更新跳转必须使用 HTTPS");
        }
        attempt.follow()
    });
    let mut builder = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(timeout)
        .user_agent("DeskBoy")
        .redirect(policy);
    let (mode, url) = current_proxy();
    match mode.as_str() {
        "direct" => {
            builder = builder.no_proxy();
        }
        "custom" => {
            if url.is_empty() {
                return Err("已选择自定义代理，但未填写代理地址".into());
            }
            let normalized = if url.contains("://") {
                url
            } else {
                format!("http://{url}")
            };
            let lower = normalized.to_ascii_lowercase();
            let normalized = if lower.starts_with("socks5://") {
                format!("socks5h://{}", &normalized[9..])
            } else if lower.starts_with("http://")
                || lower.starts_with("https://")
                || lower.starts_with("socks5h://")
            {
                normalized
            } else {
                return Err("代理地址仅支持 http://、https://、socks5:// 或 socks5h://".into());
            };
            let proxy = reqwest::Proxy::all(&normalized)
                .map_err(|e| format!("代理地址无效: {e}"))?;
            builder = builder.no_proxy().proxy(proxy);
        }
        _ => {}
    }
    builder.build().map_err(|e| e.to_string())
}

pub fn fetch(url: &str) -> Result<Manifest, String> {
    if url.trim().is_empty() {
        return Err("未配置更新地址".into());
    }
    if !url.trim().to_ascii_lowercase().starts_with("https://") {
        return Err("更新地址必须为 HTTPS".into());
    }
    let client = strict_https_client(Duration::from_secs(15))?;
    let resp = client.get(url).send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("服务器返回 {}", resp.status()));
    }
    resp.json::<Manifest>().map_err(|e| e.to_string())
}

pub fn check(url: &str, current: &str) -> Result<Option<UpdateInfo>, String> {
    let m = fetch(url)?;
    if !newer(&m.version, current) {
        return Ok(None);
    }
    let key = platform_key();
    let asset = m
        .platforms
        .get(key)
        .ok_or_else(|| format!("该版本没有 {} 安装包", key))?;
    let aurl = asset.url.trim();
    if !aurl.to_ascii_lowercase().starts_with("https://") || aurl.contains("..") {
        return Err("安装包地址无效（须为 HTTPS 且不含上级路径）".into());
    }
    let sha = asset.sha256.trim();
    if sha.is_empty() || sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("安装包缺少有效的 SHA256 校验信息，已拒绝更新".into());
    }
    Ok(Some(UpdateInfo {
        version: m.version,
        notes: m.notes,
        url: aurl.to_string(),
        sha256: sha.to_string(),
        size: asset.size,
    }))
}

/// 下载单飞锁：重复点击/并发调用只允许一个在跑，
/// 否则两个下载写同一临时文件会互相截断、校验必然失败。
static DOWNLOADING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn is_downloading() -> bool {
    DOWNLOADING.load(std::sync::atomic::Ordering::Relaxed)
}

struct DownloadGuard;
impl Drop for DownloadGuard {
    fn drop(&mut self) {
        DOWNLOADING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

pub fn download(app: &AppHandle, info: &UpdateInfo) -> Result<PathBuf, String> {
    if DOWNLOADING
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_err()
    {
        return Err("更新正在下载中，请勿重复点击".into());
    }
    let _guard = DownloadGuard;
    // 测试版资产在 GitHub 上：直连失败（网络问题/非 2xx）自动切
    // CDN 加速地址重试；正式通道地址不在 github.com 下，只尝试直连一次。
    let mut last_err = String::new();
    for cand_url in download_url_candidates(&info.url) {
        match download_from(app, info, &cand_url) {
            Ok(p) => return Ok(p),
            Err(e) => last_err = e,
        }
    }
    // 桌面端此前只发 download-done、失败靠 invoke rejection，
    // 前端未 await 时状态永远停在「正在下载…」。与 Android 对齐补
    // download-failed 事件，前端事件驱动即可显示失败并允许重试。
    let _ = app.emit_to(
        "panel",
        "download-failed",
        serde_json::json!({ "msg": last_err.clone() }),
    );
    Err(last_err)
}

fn asset_ext_from_url(url: &str) -> &'static str {
    let base = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    if base.ends_with(".app.zip") || base.ends_with(".zip") {
        "zip"
    } else if base.ends_with(".dmg") {
        "dmg"
    } else if base.ends_with(".msi") {
        "msi"
    } else if cfg!(windows) {
        "exe"
    } else if cfg!(target_os = "macos") {
        "dmg"
    } else {
        "bin"
    }
}

fn sha256_file(path: &std::path::Path) -> Result<String, String> {
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn parse_content_range_total(header_val: &str) -> Option<u64> {
    let total_part = header_val.rsplit('/').next()?.trim();
    if total_part == "*" {
        return None;
    }
    total_part.parse::<u64>().ok()
}

fn download_from(app: &AppHandle, info: &UpdateInfo, url: &str) -> Result<PathBuf, String> {
    let client = strict_https_client(Duration::from_secs(600))?;
    let ext = asset_ext_from_url(&info.url);
    let dir = std::env::temp_dir().join("dazhuang-update");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // version 来自远程清单，拼进文件名时只保留安全字符，防 ../ 穿越临时目录
    let safe_ver: String = info
        .version
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let path = dir.join(format!("DaZhuang-{}.{}", safe_ver, ext));
    let part_path = dir.join(format!("DaZhuang-{}.{}.part", safe_ver, ext));

    let expected_sha = info.sha256.trim();
    if expected_sha.len() != 64 || !expected_sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("安装包缺少有效的 SHA256 校验信息，已拒绝下载".into());
    }
    // 断点续传：复用同版本 .part 临时文件；若已下满且校验通过直接完成
    let mut existing = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
    if info.size > 0 && existing > info.size {
        let _ = std::fs::remove_file(&part_path);
        existing = 0;
    }
    if info.size > 0 && existing == info.size {
        let ok = sha256_file(&part_path)
            .map(|d| d.eq_ignore_ascii_case(expected_sha))
            .unwrap_or(false);
        if ok {
            let _ = app.emit_to(
                "panel",
                "update-progress",
                Progress {
                    received: existing,
                    total: existing,
                },
            );
            let _ = std::fs::remove_file(&path);
            std::fs::rename(&part_path, &path).map_err(|e| e.to_string())?;
            return Ok(path);
        }
        let _ = std::fs::remove_file(&part_path);
        existing = 0;
    }

    let mut req = client.get(url);
    if existing > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={}-", existing));
    }
    let mut resp = req.send().map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing > 0 {
        let _ = std::fs::remove_file(&part_path);
        existing = 0;
        resp = client.get(url).send().map_err(|e| e.to_string())?;
    }
    if !resp.status().is_success() {
        return Err(format!("下载失败：{}", resp.status()));
    }

    let is_partial = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT && existing > 0;
    let total = if is_partial {
        resp.headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range_total)
            .or_else(|| resp.content_length().map(|len| existing.saturating_add(len)))
            .unwrap_or(info.size)
    } else {
        resp.content_length().unwrap_or(info.size)
    };
    let mut received: u64 = if is_partial { existing } else { 0 };
    let mut file = if is_partial {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&part_path)
            .map_err(|e| e.to_string())?
    } else {
        std::fs::File::create(&part_path).map_err(|e| e.to_string())?
    };
    if received > 0 {
        let _ = app.emit_to("panel", "update-progress", Progress { received, total });
    }

    let mut buf = vec![0u8; 64 * 1024];
    let mut last_emit = Instant::now();
    loop {
        let n = match resp.read(&mut buf) {
            Ok(n) => n,
            Err(e) => {
                // 网络中断时保留 .part 文件，便于切镜像或再次点击时断点续传
                drop(file);
                return Err(e.to_string());
            }
        };
        if n == 0 {
            break;
        }
        if let Err(e) = file.write_all(&buf[..n]) {
            drop(file);
            let _ = std::fs::remove_file(&part_path);
            return Err(e.to_string());
        }
        received += n as u64;
        if last_emit.elapsed() >= Duration::from_millis(100) {
            last_emit = Instant::now();
            let _ = app.emit_to("panel", "update-progress", Progress { received, total });
        }
    }
    drop(file);
    let _ = app.emit_to("panel", "update-progress", Progress { received, total });
    if received == 0 {
        let _ = std::fs::remove_file(&part_path);
        return Err("下载文件为空，请重试".into());
    }
    // 连接中途断开时 read 返回 0 也会走到这里：保留 .part 供下次续传
    if total > 0 && received < total {
        return Err(format!(
            "下载中断（已下载 {}/{} 字节），重试将自动断点续传",
            received, total
        ));
    }
    let digest = sha256_file(&part_path)?;
    if !digest.eq_ignore_ascii_case(expected_sha) {
        let _ = std::fs::remove_file(&part_path);
        return Err("安装包校验失败（SHA256 不匹配）".into());
    }
    let _ = std::fs::remove_file(&path);
    std::fs::rename(&part_path, &path).map_err(|e| e.to_string())?;
    // 由 lib.rs:download_update 在记录 verified_installer_path 后用规范化长路径统一发 download-done
    Ok(path)
}

#[cfg(target_os = "windows")]
pub fn strip_verbatim(p: &std::path::Path) -> String {
    let s = p.to_string_lossy();
    if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{}", unc)
    } else {
        s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
    }
}

#[cfg(not(target_os = "windows"))]
pub fn strip_verbatim(p: &std::path::Path) -> String {
    p.to_string_lossy().to_string()
}

/// 启动后后台清理上次更新遗留的过期临时安装包与助手副本，避免 `%TEMP%\dazhuang-update` 无限增长
pub fn cleanup_stale_temp() {
    let dir = std::env::temp_dir().join("dazhuang-update");
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return;
    };
    let cutoff = std::time::SystemTime::now()
        .checked_sub(Duration::from_secs(3600));
    for item in rd.flatten() {
        let p = item.path();
        if !p.is_file() {
            continue;
        }
        let stale = match (cutoff, item.metadata().and_then(|m| m.modified()).ok()) {
            (Some(c), Some(m)) => m < c,
            _ => false,
        };
        if stale {
            let _ = std::fs::remove_file(&p);
        }
    }
}

#[cfg(target_os = "windows")]
fn clean_nsis_dir(dir: &std::path::Path) -> String {
    let raw = strip_verbatim(dir);
    raw.trim_end_matches(['\\', '/'])
        .replace('"', "")
}

/// Windows 更新助手：以 `--dazhuang-update-helper <安装器> <旧进程PID> <重拉exe> <安装目录>`
/// 启动的自复制副本走这里，在 run() 最前面拦截，不初始化 Tauri/WebView2。
/// GUI 子系统 exe 本身无控制台，全程不弹任何命令行窗口。
#[cfg(target_os = "windows")]
pub fn maybe_run_update_helper() -> bool {
    use std::os::windows::process::CommandExt;
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("--dazhuang-update-helper") {
        return false;
    }
    let installer = args.get(2).cloned().unwrap_or_default();
    let parent_pid: u32 = args.get(3).and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut relaunch = args.get(4).cloned().unwrap_or_default();
    let install_dir = args
        .get(5)
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            std::path::Path::new(&relaunch)
                .parent()
                .map(clean_nsis_dir)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_default();
    wait_process_exit(parent_pid, Duration::from_secs(30));
    let mut cmd = std::process::Command::new(&installer);
    cmd.args(["/P", "/UPDATE"]);
    if !install_dir.is_empty() {
        cmd.raw_arg(format!("/D={}", install_dir));
    }
    let status = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    let ok = matches!(&status, Ok(s) if s.success());
    if !ok {
        #[link(name = "user32")]
        extern "system" {
            fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, flags: u32) -> i32;
        }
        let code_txt = match status {
            Ok(s) => format!("退出码 {}", s.code().unwrap_or(-1)),
            Err(e) => format!("启动失败：{}", e),
        };
        let msg: Vec<u16> = format!(
            "大壮自动更新未完成（{}），可能被取消或权限不足，将重新打开原版本。",
            code_txt
        )
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
        let cap: Vec<u16> = "大壮 · 更新未完成"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        unsafe { MessageBoxW(0, msg.as_ptr(), cap.as_ptr(), 0x30); }
    } else if relaunch.is_empty() && !install_dir.is_empty() {
        let fallback_exe = std::path::Path::new(&install_dir).join("DaZhuang.exe");
        if fallback_exe.is_file() {
            relaunch = fallback_exe.to_string_lossy().to_string();
        }
    }
    if !relaunch.is_empty() && std::path::Path::new(&relaunch).is_file() {
        let _ = std::process::Command::new(&relaunch)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
    true
}

#[cfg(not(target_os = "windows"))]
pub fn maybe_run_update_helper() -> bool {
    false
}

#[cfg(target_os = "windows")]
fn wait_process_exit(pid: u32, timeout: Duration) {
    if pid == 0 {
        std::thread::sleep(Duration::from_millis(800));
        return;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn WaitForSingleObject(handle: isize, ms: u32) -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }
    const SYNCHRONIZE: u32 = 0x0010_0000;
    unsafe {
        let h = OpenProcess(SYNCHRONIZE, 0, pid);
        if h == 0 {
            // 进程已退出或无权限打开：短暂等待文件句柄释放即可
            std::thread::sleep(Duration::from_millis(800));
            return;
        }
        WaitForSingleObject(h, timeout.as_millis() as u32);
        CloseHandle(h);
    }
    // 进程退出后 exe 文件锁释放还有一瞬延迟，留一点余量给 NSIS 覆盖
    std::thread::sleep(Duration::from_millis(300));
}

#[cfg(target_os = "windows")]
fn spawn_update_helper(installer: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // 只用 CREATE_NO_WINDOW，绝不能叠加 DETACHED_PROCESS（叠加后前者失效弹窗）
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = std::env::temp_dir().join("dazhuang-update");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let helper = dir.join("dazhuang-update-helper.exe");
    // 复制失败常见于上次助手还没退出占用文件：换带 PID 的名字再试
    let helper = if std::fs::copy(&exe, &helper).is_ok() {
        helper
    } else {
        let alt = dir.join(format!("dazhuang-update-helper-{}.exe", std::process::id()));
        std::fs::copy(&exe, &alt).map_err(|e| e.to_string())?;
        alt
    };
    let install_dir = exe
        .parent()
        .map(clean_nsis_dir)
        .unwrap_or_default();
    // 便携版/安装版统一带上原路径，取消或失败后都能回到原版本
    let relaunch = exe.to_string_lossy().to_string();
    std::process::Command::new(&helper)
        .arg("--dazhuang-update-helper")
        .arg(installer)
        .arg(std::process::id().to_string())
        .arg(relaunch)
        .arg(install_dir)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

pub fn install(app: &AppHandle, path: &str) -> Result<(), String> {
    if path.is_empty() {
        return Err("安装包不存在".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // 不能先拉起安装器再退出：NSIS 启动即检查 DaZhuang.exe 是否运行，
        // 旧进程还在（尤其以管理员运行时普通权限安装器 taskkill 被拒）
        // 会报 "Insufficient permissions to close DaZhuang"。
        // 旧实现用 cmd /C "ping ... & start ..." 延迟拉起，有三个坑：
        // 1) DETACHED_PROCESS 与 CREATE_NO_WINDOW 同用时后者被系统忽略，
        //    cmd 必然弹出可见控制台窗口；
        // 2) 用户关掉该窗口（或 ping/start 被安全软件拦截）整条链就断了，
        //    安装器根本没启动，本进程却已退出，表现为升级失败；
        // 3) 路径经 cmd 引号解析，含空格/特殊字符时 start 容易失败。
        // 改为自复制助手：把本 exe 复制到临时目录改名后以隐藏参数启动，
        // 助手等本进程真正退出后直接 CreateProcess 安装器（不经任何 shell），
        // 装完再拉起新版。改名是必须的：助手若仍叫 DaZhuang.exe，
        // NSIS 的运行检查与 hooks 里的 taskkill 会把助手一起误杀。
        // 助手继承本进程权限令牌，旧版若管理员运行，安装器同为管理员权限。
        if !std::path::Path::new(path).is_file() {
            return Err("安装包不存在，请重新下载".into());
        }
        spawn_update_helper(path).or_else(|_| {
            // 助手拉起失败时兜底直接启动安装器（NSIS hooks 会强杀旧进程），
            // 仍失败则报错且不退出本进程，用户可重试，不会升级到一半消失。
            let install_dir = std::env::current_exe()
                .ok()
                .and_then(|e| e.parent().map(clean_nsis_dir))
                .unwrap_or_default();
            let mut cmd = std::process::Command::new(path);
            cmd.args(["/P", "/UPDATE"]);
            if !install_dir.is_empty() {
                cmd.raw_arg(format!("/D={}", install_dir));
            }
            cmd.spawn()
                .map(|_| ())
                .map_err(|e| format!("启动安装器失败：{}", e))
        })?;
    }
    #[cfg(target_os = "macos")]
    {
        if !std::path::Path::new(path).is_file() {
            return Err("安装包不存在，请重新下载".into());
        }
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = path;
        return Err("当前平台请手动安装".into());
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        crate::platform::shutdown_hooks();
        handle.exit(0);
    });
    Ok(())
}

// ============================================================================
// 测试版更新通道（设置里「检查测试版更新」开关，默认关闭）
//
// 【重要 / 不得更改】测试版更新只能检查 LOWERTOP/DeskBoy 这一个仓库的版本
// （含发行版与预发行版）。本功能是 LOWERTOP 为其 DeskBoy 分支单独添加的，
// 与上游源仓库无关；即使本代码被 PR 回源仓库，也不得把下面的仓库地址改成
// 源仓库或任何其他仓库——改掉会导致测试版用户被导向错误版本的更新。
// 如需调整，只能改 CDN 加速前缀，不能改仓库本身。
// ============================================================================
const BETA_REPO_API: &str =
    "https://api.github.com/repos/LOWERTOP/DeskBoy/releases?per_page=10";
// GitHub 加速 CDN 前缀（直连失败时自动切换，顺序即优先级）
const BETA_CDN_PREFIXES: [&str; 2] = ["https://gh-proxy.com/", "https://ghfast.top/"];
static LAST_GOOD_CDN: OnceLock<Mutex<Option<&'static str>>> = OnceLock::new();

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

/// 给 GitHub 直连地址生成「直连 + CDN 加速」的尝试顺序
fn beta_url_candidates(url: &str) -> Vec<String> {
    let mut v = vec![url.to_string()];
    if url.starts_with("https://github.com/") || url.starts_with("https://api.github.com/") {
        for p in BETA_CDN_PREFIXES {
            v.push(format!("{}{}", p, url));
        }
    }
    v
}

fn download_url_candidates(url: &str) -> Vec<String> {
    let base = beta_url_candidates(url);
    let preferred = LAST_GOOD_CDN
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| *g);
    let Some(pref) = preferred else {
        return base;
    };
    if !(url.starts_with("https://github.com/") || url.starts_with("https://api.github.com/")) {
        return base;
    }
    let pref_url = format!("{}{}", pref, url);
    let mut out = vec![pref_url.clone()];
    for u in base {
        if u != pref_url {
            out.push(u);
        }
    }
    out
}

fn beta_asset_arch_ok(name_low: &str) -> bool {
    let has_arm64 = name_low.contains("aarch64") || name_low.contains("arm64");
    let has_x64 = name_low.contains("x86_64") || name_low.contains("x64") || name_low.contains("amd64");
    let has_universal = name_low.contains("universal");
    if has_universal {
        return true;
    }
    if cfg!(target_arch = "aarch64") {
        has_arm64 || !has_x64
    } else if cfg!(target_arch = "x86_64") {
        has_x64 || !has_arm64
    } else {
        true
    }
}

fn beta_pick_asset<'a>(assets: &'a [GhAsset]) -> Option<&'a GhAsset> {
    // Windows 只认 Setup 安装包：便携 DaZhuang.exe 被 /P /UPDATE 拉起
    // 只会再启动一只桌宠而非安装，宁可回退上一版/报资产未就绪。
    let prefs: &[&str] = if cfg!(windows) {
        &["setup.exe"]
    } else if cfg!(target_os = "macos") {
        &[".dmg", ".app.zip"]
    } else {
        &[]
    };
    for suf in prefs {
        if let Some(a) = assets.iter().find(|a| {
            let low = a.name.to_ascii_lowercase();
            low.ends_with(suf) && beta_asset_arch_ok(&low)
        }) {
            return Some(a);
        }
    }
    None
}

fn valid_beta_asset(asset: &GhAsset) -> Option<String> {
    if !asset
        .browser_download_url
        .starts_with("https://github.com/LOWERTOP/DeskBoy/releases/download/")
        || asset.browser_download_url.contains("..")
    {
        return None;
    }
    asset
        .digest
        .as_deref()
        .and_then(|d| d.strip_prefix("sha256:"))
        .filter(|d| d.len() == 64 && d.chars().all(|c| c.is_ascii_hexdigit()))
        .map(String::from)
}

/// 检查测试版更新：取 LOWERTOP/DeskBoy Releases 列表最新一条
/// （含预发行版，故不用 /releases/latest）。直连失败自动切 CDN。
pub fn check_beta(current: &str) -> Result<Option<UpdateInfo>, String> {
    let client = strict_https_client(Duration::from_secs(15))?;
    let mut last_err = String::new();
    let mut releases: Option<Vec<GhRelease>> = None;
    for url in beta_url_candidates(BETA_REPO_API) {
        match client.get(&url).send() {
            Ok(resp) if resp.status().is_success() => match resp.json::<Vec<GhRelease>>() {
                Ok(r) => {
                    let matched_cdn = BETA_CDN_PREFIXES
                        .iter()
                        .copied()
                        .find(|p| url.starts_with(p));
                    if let Ok(mut slot) = LAST_GOOD_CDN.get_or_init(|| Mutex::new(None)).lock() {
                        *slot = matched_cdn;
                    }
                    releases = Some(r);
                    break;
                }
                Err(e) => last_err = e.to_string(),
            },
            Ok(resp) => last_err = format!("服务器返回 {}", resp.status()),
            Err(e) => last_err = e.to_string(),
        }
    }
    let releases = releases.ok_or_else(|| format!("测试版更新检查失败：{}", last_err))?;
    if releases.iter().all(|r| r.draft) {
        return Err("仓库暂无发行版本".to_string());
    }
    // 列表按发布时间倒序：取第一个「版本比当前新、资产已上传且校验信息有效」的发行版；
    // 最新一条还在 CI 上传资产或未带 SHA256 时回退上一条可用版本。
    let mut newer_without_asset: Option<String> = None;
    let mut picked: Option<(&GhRelease, &GhAsset, String, String)> = None;
    for rel in releases.iter().filter(|r| !r.draft) {
        let version = rel.tag_name.trim_start_matches(['v', 'V']).to_string();
        if !newer(&version, current) {
            continue;
        }
        match beta_pick_asset(&rel.assets) {
            Some(asset) => {
                if let Some(sha256) = valid_beta_asset(asset) {
                    picked = Some((rel, asset, version, sha256));
                    break;
                } else if newer_without_asset.is_none() {
                    newer_without_asset = Some(version);
                }
            }
            None => {
                if newer_without_asset.is_none() {
                    newer_without_asset = Some(version);
                }
            }
        }
    }
    let (rel, asset, version, sha256) = match picked {
        Some(p) => p,
        None => {
            return match newer_without_asset {
                Some(v) => Err(format!(
                    "新版本 v{} 的 {} 安装包尚未就绪，请稍后再试",
                    v,
                    platform_key()
                )),
                None => Ok(None),
            }
        }
    };
    let notes = if rel.body.trim().is_empty() {
        rel.name.clone()
    } else {
        rel.body.clone()
    };
    let _ = rel.prerelease;
    Ok(Some(UpdateInfo {
        version,
        notes,
        url: asset.browser_download_url.clone(),
        sha256,
        size: asset.size,
    }))
}
