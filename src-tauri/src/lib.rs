// 大壮桌宠 · 全平台版后端（Windows / macOS）
mod characters;
mod config;
mod updater;

#[cfg(windows)]
#[path = "win.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "mac.rs"]
mod platform;

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    #[derive(Clone, Copy, Debug)]
    pub struct ForegroundInfo {
        pub rect: (f64, f64, f64, f64),
        pub mon_bounds: (f64, f64, f64, f64),
        pub mon_work: (f64, f64, f64, f64),
        pub is_fullscreen: bool,
        pub id: i64,
    }
    pub fn cursor_desktop() -> Option<(f64, f64)> { None }
    pub fn foreground_info() -> Option<ForegroundInfo> { None }
    pub fn window_at(_x0: f64, _x1: f64, _y: f64, _tol: f64) -> Option<ForegroundInfo> { None }
    pub fn window_gone(_id: i64) -> bool { false }
    pub fn volume_pct() -> Option<f64> { None }
    pub fn audio_peak() -> Option<f64> { None }
    pub fn audio_reset() {}
    pub fn lbutton_down() -> bool { false }
    pub fn virtual_screen() -> Option<(i32, i32, i32, i32)> { None }
    pub fn cursor_monitor_rect() -> Option<(i32, i32, i32, i32)> { None }
    pub fn set_fx_hwnd(_hwnd: isize) {}
    pub fn set_shot_hwnd(_hwnd: isize) {}
    pub fn set_sock_hwnd(_hwnd: isize) {}
    pub fn set_pet_visible(_visible: bool) {}
    pub fn bring_topmost_no_activate(_hwnd: isize) {}
    pub fn set_pin_topmost(_on: bool) {}
    pub fn force_pin_topmost(_hwnd: isize) {}
    pub fn rbutton_down() -> bool { false }
    pub fn bring_window_to_front(_hwnd: isize) {}
    pub fn register_pet_hwnd(_hwnd: isize) {}
    pub fn local_timestamp() -> Option<String> { None }
    pub fn known_folder_path(_kind: &str) -> Option<std::path::PathBuf> { None }
    pub fn shutdown_hooks() {}
}

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
#[cfg(not(windows))]
use tauri::LogicalPosition;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

/// 已经走「退出程序」流程：此时桌宠窗口的 CloseRequested 不能再拦，否则退不掉
static EXITING: AtomicBool = AtomicBool::new(false);

pub struct AppState {
    pub config_path: OnceLock<PathBuf>,
    pub characters_dir: OnceLock<PathBuf>,
    pub pin_topmost: AtomicBool,
    /// 采集开关下沉 Rust：关掉时后台线程不采集/不上报（见 S5/M4）
    pub key_log: AtomicBool,
    pub clip_on: AtomicBool,
    pub music_on: AtomicBool,
    pub peek_folder: AtomicBool,
    pub shot_enabled: AtomicBool,
    pub follow_on: AtomicBool,
    pub calibrator_closing: AtomicBool,
    pub calibrator_close_gen: AtomicU64,
    pub sock_ready: AtomicBool,
    pub fx_hide_gen: AtomicU64,
    pub sock_hide_gen: AtomicU64,
    pub shot_hide_gen: AtomicU64,
    pub panel_hide_gen: AtomicU64,
    /// 隐藏桌宠时连带隐藏的面板/角色助手原可见状态，显示时按原状态恢复
    pub panel_hidden_with_pet: AtomicBool,
    pub calibrator_hidden_with_pet: AtomicBool,
    pub shot_seq: AtomicU64,
    pub config_gen: AtomicU64,
    pub hit_dirty: AtomicBool,
    pub pending_fx: Mutex<Vec<serde_json::Value>>,
    pub pending_sock: Mutex<Option<serde_json::Value>>,
    pub pending_sock_preload: Mutex<Option<serde_json::Value>>,
    /// 每只桌宠窗口一份命中掩膜（多只大壮互不干扰）
    pub hit: Mutex<HashMap<String, HitMask>>,
    /// 每只桌宠窗口一份拖拽状态
    pub dragging: Mutex<HashMap<String, bool>>,
    /// 多只大壮碰撞用：各窗口上报的实时矩形
    pub inst: Mutex<HashMap<String, InstRect>>,
    pub update: Mutex<Option<updater::UpdateInfo>>,
    pub verified_installer_path: Mutex<Option<PathBuf>>,
    pub pending_remind_prefill: Mutex<Option<String>>,
    pub monitor_cache: Mutex<Option<(u64, Vec<MonitorRect>)>>,
    pub desired_rects: Mutex<HashMap<String, (i32, i32, f64, f64)>>,
    pub hotkey: Mutex<String>,
    pub shot_hotkey: Mutex<String>,
    /// 飞袜窗口来源仲裁（M17）：单 sock 窗口多只桌宠共用，记录当前
    /// owner 窗口 label 与代次；非 owner 的 hide/move 不得干扰在飞的袜子
    pub sock_owner: Mutex<Option<(String, u64)>>,
    pub shot: Mutex<Option<ShotData>>,
}

impl AppState {
    fn new() -> Self {
        Self {
            config_path: OnceLock::new(),
            characters_dir: OnceLock::new(),
            pin_topmost: AtomicBool::new(false),
            key_log: AtomicBool::new(true),
            clip_on: AtomicBool::new(true),
            music_on: AtomicBool::new(true),
            peek_folder: AtomicBool::new(false),
            shot_enabled: AtomicBool::new(false),
            follow_on: AtomicBool::new(false),
            calibrator_closing: AtomicBool::new(false),
            calibrator_close_gen: AtomicU64::new(0),
            sock_ready: AtomicBool::new(false),
            fx_hide_gen: AtomicU64::new(0),
            sock_hide_gen: AtomicU64::new(0),
            shot_hide_gen: AtomicU64::new(0),
            panel_hide_gen: AtomicU64::new(0),
            panel_hidden_with_pet: AtomicBool::new(false),
            calibrator_hidden_with_pet: AtomicBool::new(false),
            shot_seq: AtomicU64::new(0),
            config_gen: AtomicU64::new(0),
            hit_dirty: AtomicBool::new(true),
            pending_fx: Mutex::new(Vec::new()),
            pending_sock: Mutex::new(None),
            pending_sock_preload: Mutex::new(None),
            hit: Mutex::new(HashMap::new()),
            dragging: Mutex::new(HashMap::new()),
            inst: Mutex::new(HashMap::new()),
            update: Mutex::new(None),
            verified_installer_path: Mutex::new(None),
            pending_remind_prefill: Mutex::new(None),
            monitor_cache: Mutex::new(None),
            desired_rects: Mutex::new(HashMap::new()),
            hotkey: Mutex::new(String::new()),
            shot_hotkey: Mutex::new(String::new()),
            sock_owner: Mutex::new(None),
            shot: Mutex::new(None),
        }
    }

    fn cfg_path(&self) -> &PathBuf {
        self.config_path.get_or_init(config::resolve)
    }

    fn chars_dir(&self) -> &PathBuf {
        self.characters_dir
            .get_or_init(|| characters::characters_dir(self.cfg_path()))
    }
}

fn async_lock(
    cell: &'static OnceLock<tauri::async_runtime::Mutex<()>>,
) -> &'static tauri::async_runtime::Mutex<()> {
    cell.get_or_init(|| tauri::async_runtime::Mutex::new(()))
}

fn decode_percent(s: &str) -> String {
    let bytes = s.as_bytes();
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
    String::from_utf8_lossy(&out).to_string()
}

pub struct ShotData {
    pub seq: u64,
    pub bmp: Arc<Vec<u8>>,
    pub w: i32,
    pub h: i32,
    pub x: i32,
    pub y: i32,
    pub mon_x: i32,
    pub mon_y: i32,
    pub mon_w: i32,
    pub mon_h: i32,
}

#[derive(Clone, Copy, Default)]
pub struct InstRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub vx: f64,
    pub vy: f64,
    pub at: u64,
}

fn epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Default, Clone)]
pub struct HitMask {
    pub w: u32,
    pub h: u32,
    pub cells: Vec<u8>,
}

#[derive(Serialize)]
struct EnvInfo {
    version: String,
    platform: String,
    config: String,
    char_protocol_base: String,
    shot_protocol_base: String,
    characters_dir: String,
}

#[derive(Serialize, Clone)]
struct WorkRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Serialize, Clone)]
struct MonitorRect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    work_x: f64,
    work_y: f64,
    work_w: f64,
    work_h: f64,
    scale: f64,
    dpr: f64,
    primary: bool,
}

#[derive(Serialize)]
struct LayoutInfo {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    scale: f64,
    work: WorkRect,
    monitors: Vec<MonitorRect>,
}

/// 桌面坐标换算因子：Windows 下桌面坐标为物理像素（= scale_factor），macOS 下为逻辑点（= 1.0）
fn coord_scale(m: &Monitor) -> f64 {
    if cfg!(windows) {
        m.scale_factor()
    } else {
        1.0
    }
}

fn monitor_to_rect(m: &Monitor, primary: Option<&Monitor>) -> MonitorRect {
    let dpr = m.scale_factor();
    let div = if cfg!(windows) { 1.0 } else { dpr };
    let pos = m.position();
    let sz = m.size();
    let wa = m.work_area();
    let is_primary = primary
        .map(|p| p.position() == pos && p.size() == sz)
        .unwrap_or(false);
    MonitorRect {
        x: pos.x as f64 / div,
        y: pos.y as f64 / div,
        w: sz.width as f64 / div,
        h: sz.height as f64 / div,
        work_x: wa.position.x as f64 / div,
        work_y: wa.position.y as f64 / div,
        work_w: wa.size.width as f64 / div,
        work_h: wa.size.height as f64 / div,
        scale: coord_scale(m),
        dpr,
        primary: is_primary,
    }
}

fn collect_monitors(window: &WebviewWindow) -> Vec<MonitorRect> {
    let primary = window.primary_monitor().ok().flatten();
    let mons = window.available_monitors().unwrap_or_default();
    mons.iter()
        .map(|m| monitor_to_rect(m, primary.as_ref()))
        .collect()
}

fn collect_monitors_cached(window: &WebviewWindow, state: Option<&AppState>) -> Vec<MonitorRect> {
    if let Some(st) = state {
        let now = epoch_ms();
        if let Ok(cache) = st.monitor_cache.lock() {
            if let Some((ts, ref mons)) = *cache {
                if !mons.is_empty() && now.saturating_sub(ts) < 500 {
                    return mons.clone();
                }
            }
        }
        let mons = collect_monitors(window);
        if let Ok(mut cache) = st.monitor_cache.lock() {
            *cache = Some((now, mons.clone()));
        }
        return mons;
    }
    collect_monitors(window)
}

fn dist_sq_to_rect(px: f64, py: f64, rx: f64, ry: f64, rw: f64, rh: f64) -> f64 {
    let dx = if px < rx {
        rx - px
    } else if px > rx + rw {
        px - (rx + rw)
    } else {
        0.0
    };
    let dy = if py < ry {
        ry - py
    } else if py > ry + rh {
        py - (ry + rh)
    } else {
        0.0
    };
    dx * dx + dy * dy
}

fn monitor_for_point(mons: &[MonitorRect], px: f64, py: f64) -> Option<MonitorRect> {
    if let Some(hit) = mons
        .iter()
        .find(|m| px >= m.x && px < m.x + m.w && py >= m.y && py < m.y + m.h)
    {
        return Some(hit.clone());
    }
    mons.iter()
        .min_by(|a, b| {
            let da = dist_sq_to_rect(px, py, a.x, a.y, a.w, a.h);
            let db = dist_sq_to_rect(px, py, b.x, b.y, b.w, b.h);
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        })
        .cloned()
}

/// 窗口矩形所在显示器：按「最大重叠面积」选，和 Windows 自己对窗口归属的判定
/// （MonitorFromWindow 取交集最大的显示器）保持一致。
/// 旧实现按窗口中心点选，窗口横跨两块不同缩放的屏幕时，物理尺寸会按另一块屏幕的
/// 缩放算，而 WebView 实际按最大重叠显示器的 DPI 渲染 → 人物忽大忽小 / 被裁掉一截。
fn monitor_for_rect(mons: &[MonitorRect], x: f64, y: f64, w: f64, h: f64) -> Option<MonitorRect> {
    let mut best: Option<(f64, MonitorRect)> = None;
    for m in mons {
        let ix = (x + w).min(m.x + m.w) - x.max(m.x);
        let iy = (y + h).min(m.y + m.h) - y.max(m.y);
        let area = if ix > 0.0 && iy > 0.0 { ix * iy } else { 0.0 };
        if area > 0.0 {
            let better = match &best {
                Some((ba, _)) => area > *ba,
                None => true,
            };
            if better {
                best = Some((area, m.clone()));
            }
        }
    }
    if let Some((_, m)) = best {
        return Some(m);
    }
    monitor_for_point(mons, x + w * 0.5, y + h * 0.5)
}

fn record_desired(state: &AppState, label: &str, x: i32, y: i32, lw: f64, lh: f64) {
    if let Ok(mut map) = state.desired_rects.lock() {
        map.insert(label.to_string(), (x, y, lw, lh));
    }
}

fn apply_rect_on_window(
    window: &WebviewWindow,
    state: Option<&AppState>,
    x: f64,
    y: f64,
    lw: f64,
    lh: f64,
) -> f64 {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }
    let lw = lw.max(1.0);
    let lh = lh.max(1.0);

    #[cfg(windows)]
    {
        let mons = collect_monitors_cached(window, state);
        let cur_scale = window.scale_factor().unwrap_or(1.0);
        let target_scale = monitor_for_rect(&mons, x, y, lw * cur_scale, lh * cur_scale)
            .map(|m| m.scale)
            .unwrap_or(cur_scale);
        let pw = (lw * target_scale).round().max(1.0) as i32;
        let ph = (lh * target_scale).round().max(1.0) as i32;
        let px = x.round() as i32;
        let py = y.round() as i32;
        if let Some(st) = state {
            record_desired(st, window.label(), px, py, lw, lh);
        }
        let need_resize = window
            .outer_size()
            .map(|s| (s.width as i32 - pw).abs() > 1 || (s.height as i32 - ph).abs() > 1)
            .unwrap_or(true);
        if let Ok(hwnd) = window.hwnd() {
            platform::set_hwnd_rect(hwnd.0 as isize, px, py, pw, ph, need_resize);
            return target_scale;
        }
        let _ = window.set_size(LogicalSize::new(lw, lh));
        let _ = window.set_position(PhysicalPosition::new(px, py));
        return target_scale;
    }

    #[cfg(not(windows))]
    {
        let _ = state;
        let scale = window.scale_factor().unwrap_or(1.0);
        let need_resize = window
            .outer_size()
            .map(|s| {
                let cur_w = s.width as f64 / scale;
                let cur_h = s.height as f64 / scale;
                (cur_w - lw).abs() > 0.5 || (cur_h - lh).abs() > 0.5
            })
            .unwrap_or(true);
        if need_resize {
            let _ = window.set_size(LogicalSize::new(lw, lh));
        }
        let _ = window.set_position(LogicalPosition::new(x, y));
        scale
    }
}

// 版本号跟随上游并加开发号：上游 2.3.0-5 → 本仓 2.3.0-5-Dev.01。
// Cargo/tauri/package 内部 semver 写 2.3.0-5-Dev.1（.01 前导零不合
// semver），此处派生显示版时把开发号补零到两位；不再手写死版本号，
// 避免漏改导致设置里显示旧版本、更新检查反复提示。
fn app_version() -> &'static str {
    static V: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    V.get_or_init(|| {
        let v = env!("CARGO_PKG_VERSION");
        match v.rsplit_once("-Dev.") {
            Some((base, n)) => match n.parse::<u32>() {
                Ok(n) => format!("{base}-Dev.{n:02}"),
                Err(_) => v.to_string(),
            },
            None => format!("{}-Dev", v.replacen('-', ".", 1)),
        }
    })
}

/// 把配置里的采集开关同步到 Rust 状态与 Windows 钩子
fn apply_switches(state: &AppState, text: &str) {
    let key = ini_bool(text, "key_log", true);
    let clip = ini_bool(text, "clip", true);
    state.key_log.store(key, Ordering::Relaxed);
    state.clip_on.store(clip, Ordering::Relaxed);
    state.music_on.store(ini_bool(text, "music", true), Ordering::Relaxed);
    state
        .peek_folder
        .store(ini_bool(text, "peek_folder", false), Ordering::Relaxed);
    state
        .shot_enabled
        .store(ini_bool(text, "shot_enabled", false), Ordering::Relaxed);
    let pin = ini_bool(text, "pin_topmost", true);
    state.pin_topmost.store(pin, Ordering::Relaxed);
    state
        .follow_on
        .store(ini_bool(text, "follow", false), Ordering::Relaxed);
    let proxy_mode = config::ini_get(text, "pet", "proxy_mode").unwrap_or_else(|| "system".to_string());
    let proxy_url = config::ini_get(text, "pet", "proxy_url").unwrap_or_default();
    updater::set_proxy(proxy_mode, proxy_url);
    #[cfg(windows)]
    {
        platform::set_key_enabled(key);
        platform::set_clip_enabled(clip);
        platform::set_pin_topmost(pin);
    }
}

/// 统一的面板隐藏并闲置延迟销毁路径：
/// 立即隐藏避免视觉延迟，保留 20 秒热缓存让右键/圆环二次打开瞬开，超时无操作再 destroy 释放 WebView2 内存
fn hide_panel_restore(app: &AppHandle) {
    // 用户自己关面板：清掉「随桌宠隐藏」的恢复记录，显示桌宠时不再把面板弹回来
    app.state::<AppState>()
        .panel_hidden_with_pet
        .store(false, Ordering::SeqCst);
    let gen = app
        .state::<AppState>()
        .panel_hide_gen
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    if let Some(panel) = app.get_webview_window("panel") {
        // 记忆标准设置窗口外框尺寸与位置：所有隐藏路径（X/Esc/关闭按钮）统一在此保存，
        // 外框与 apply_rect_on_window 的外框口径一致，避免标题栏高度逐次吞掉高度
        if panel.is_visible().unwrap_or(false)
            && !panel.is_maximized().unwrap_or(false)
            && !panel.is_minimized().unwrap_or(false)
        {
            let sf = panel.scale_factor().unwrap_or(1.0).max(0.5);
            if let (Ok(sz), Ok(pos)) = (panel.outer_size(), panel.outer_position()) {
                if pos.x > -10000 && pos.y > -10000 {
                let st = app.state::<AppState>();
                let mut txt = config::read(st.cfg_path());
                txt = config::ini_set(&txt, "pet", "panel_w", &format!("{:.0}", (sz.width as f64 / sf).max(680.0)));
                txt = config::ini_set(&txt, "pet", "panel_h", &format!("{:.0}", (sz.height as f64 / sf).max(520.0)));
                txt = config::ini_set(&txt, "pet", "panel_x", &format!("{}", pos.x));
                txt = config::ini_set(&txt, "pet", "panel_y", &format!("{}", pos.y));
                let _ = config::write(st.cfg_path(), &txt);
                }
            }
        }
        let _ = panel.hide();
        let h = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(20));
            loop {
                if h.state::<AppState>().panel_hide_gen.load(Ordering::SeqCst) != gen {
                    return;
                }
                if !updater::is_downloading() {
                    break;
                }
                std::thread::sleep(Duration::from_secs(5));
            }
            tauri::async_runtime::block_on(async move {
                let _g = async_lock(&PANEL_BUILD_LOCK).lock().await;
                if h.state::<AppState>().panel_hide_gen.load(Ordering::SeqCst) != gen {
                    return;
                }
                if let Some(p) = h.get_webview_window("panel") {
                    if !p.is_visible().unwrap_or(false) {
                        let _ = p.destroy();
                    }
                }
            });
        });
    }
    let _ = app.emit_to("panel", "panel-close", serde_json::json!({}));
    for (label, w) in app.webview_windows() {
        if label.starts_with("pet") {
            let _ = w.emit("panel-close", serde_json::json!({}));
            let _ = w.set_always_on_top(true);
            #[cfg(windows)]
            if let Ok(hwnd) = w.hwnd() {
                platform::ensure_above_taskbar(hwnd.0 as isize, None, platform::taskbar_guard());
            }
        }
    }
}

/// 召唤目标校验：拒绝通配符/控制字符/根目录，必须是真实存在的路径，返回规范化路径
fn validate_summon_path(raw: &str) -> Option<String> {
    let p = raw.trim().trim_matches('"');
    if p.is_empty()
        || p.contains('*')
        || p.contains('?')
        || p.chars().any(|c| c.is_control())
    {
        return None;
    }
    let canon = Path::new(p).canonicalize().ok()?;
    if canon.parent().is_none() {
        return None;
    }
    let s = canon.to_string_lossy().to_string();
    // Windows canonicalize 的 \\?\ 前缀前端/回收站都不认，剥掉
    let clean = s
        .strip_prefix(r"\\?\UNC\")
        .map(|r| format!(r"\\{}", r))
        .or_else(|| s.strip_prefix(r"\\?\").map(|r| r.to_string()))
        .unwrap_or(s);
    Some(clean)
}

/// 把召唤事件只发给主宠（走单实例参数传递，不再用可伪造的 summon.cmd 文件轮询）
fn emit_summon(app: &AppHandle, raw: &str) {
    let Some(path) = validate_summon_path(raw) else {
        return;
    };
    let cur = platform::cursor_desktop().unwrap_or((0.0, 0.0));
    if let Some(pet) = app.get_webview_window("pet") {
        let _ = pet.emit(
            "summon",
            serde_json::json!({ "path": path, "x": cur.0, "y": cur.1 }),
        );
    }
}

fn summon_arg(args: &[String]) -> Option<String> {
    let i = args.iter().position(|a| a == "--summon")?;
    args.get(i + 1).cloned()
}

#[tauri::command]
fn get_env(state: State<AppState>) -> EnvInfo {
    let char_protocol_base = if cfg!(windows) {
        "http://petchar.localhost".to_string()
    } else {
        "petchar://localhost".to_string()
    };
    let shot_protocol_base = if cfg!(windows) {
        "http://petshot.localhost".to_string()
    } else {
        "petshot://localhost".to_string()
    };
    EnvInfo {
        version: app_version().to_string(),
        platform: std::env::consts::OS.to_string(),
        config: config::read(state.cfg_path()),
        char_protocol_base,
        shot_protocol_base,
        characters_dir: state.chars_dir().to_string_lossy().to_string(),
    }
}

#[tauri::command]
fn load_config(state: State<AppState>) -> String {
    config::read(state.cfg_path())
}

fn ini_bool(text: &str, key: &str, default: bool) -> bool {
    config::ini_get(text, "pet", key)
        .map(|v| !matches!(v.trim(), "0" | "false" | "False" | "off"))
        .unwrap_or(default)
}

#[tauri::command]
fn save_config(app: AppHandle, state: State<AppState>, text: String) -> Result<(), String> {
    let prev_pin = state.pin_topmost.load(Ordering::Relaxed);
    apply_switches(&state, &text);
    let next_pin = state.pin_topmost.load(Ordering::Relaxed);
    #[cfg(windows)]
    if next_pin && !prev_pin {
        for (label, w) in app.webview_windows() {
            if label.starts_with("pet") {
                if let Ok(hwnd) = w.hwnd() {
                    platform::force_pin_topmost(hwnd.0 as isize);
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = &app;
    // 保存失败回传前端，不再静默吞掉（只读/杀软拦截时用户能看到提示）；
    // 先写盘完成再递增 config_gen，避免 quit 线程抢在写盘完成前 exit(0)。
    // 桌宠定时落盘（如陪伴统计/位置保存）不持有面板窗口几何字段：
    // 若 incoming text 缺失 panel_w/h/x/y，保留磁盘现有值，防止跨屏记忆的设置窗口位置被抹掉
    let mut final_text = text;
    let existing = config::read(state.cfg_path());
    for key in ["panel_w", "panel_h", "panel_x", "panel_y"] {
        if config::ini_get(&final_text, "pet", key).is_none() {
            if let Some(val) = config::ini_get(&existing, "pet", key) {
                final_text = config::ini_set(&final_text, "pet", key, &val);
            }
        }
    }
    let res = config::write(state.cfg_path(), &final_text);
    state.config_gen.fetch_add(1, Ordering::SeqCst);
    res
}

#[tauri::command]
fn request_seat(app: AppHandle, window: WebviewWindow) -> Option<serde_json::Value> {
    if window.label() != "pet" {
        return None;
    }
    let primary = window.primary_monitor().ok().flatten();
    let pet_mon = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| primary.clone());
    let pet_mr = pet_mon
        .as_ref()
        .map(|m| monitor_to_rect(m, primary.as_ref()))?;
    let fg = platform::foreground_info()
        .filter(|i| !i.is_fullscreen || fg_same_monitor(&window, i, &pet_mr));
    let fg_id = fg.as_ref().map(|i| i.id).unwrap_or(0);
    let (rect, work, is_taskbar) = if let Some(info) = fg {
        (info.rect, fg_work_rect(&window, &info, Some(&pet_mr)), false)
    } else {
        let work = WorkRect {
            x: pet_mr.work_x,
            y: pet_mr.work_y,
            w: pet_mr.work_w,
            h: pet_mr.work_h,
        };
        ((pet_mr.work_x, pet_mr.work_y + pet_mr.work_h, pet_mr.work_w, 2.0), work, true)
    };
    let payload = serde_json::json!({
        "x": rect.0.round() as i64,
        "y": rect.1.round() as i64,
        "w": rect.2.round() as i64,
        "h": rect.3.round() as i64,
        "is_taskbar": is_taskbar,
        "id": fg_id,
        "work": {
            "x": work.x.round() as i64,
            "y": work.y.round() as i64,
            "w": work.w.round() as i64,
            "h": work.h.round() as i64
        }
    });
    let _ = app.emit_to("pet", "seat", payload.clone());
    Some(payload)
}

#[tauri::command]
fn snap_target(x0: f64, x1: f64, y: f64, tol: f64) -> Option<serde_json::Value> {
    let info = platform::window_at(x0, x1, y, tol)?;
    Some(serde_json::json!({
        "x": info.rect.0.round() as i64, "y": info.rect.1.round() as i64,
        "w": info.rect.2.round() as i64, "h": info.rect.3.round() as i64,
        "is_taskbar": false, "id": info.id
    }))
}

#[tauri::command]
fn set_window_rect(
    window: WebviewWindow,
    state: State<AppState>,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> serde_json::Value {
    let scale = apply_rect_on_window(&window, Some(&state), x, y, w, h);
    serde_json::json!({ "x": x.round() as i64, "y": y.round() as i64, "scale": scale })
}

#[tauri::command]
fn get_layout(window: WebviewWindow, state: State<AppState>) -> LayoutInfo {
    let dpr = window.scale_factor().unwrap_or(1.0);
    let div = if cfg!(windows) { 1.0 } else { dpr };
    let pos = window.outer_position().unwrap_or(PhysicalPosition::new(0, 0));
    let size = window.outer_size().unwrap_or_default();
    let monitors = collect_monitors_cached(&window, Some(&state));
    let primary = window.primary_monitor().ok().flatten();
    let cur = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| primary.clone());
    let (scale, work) = if let Some(m) = cur {
        let mr = monitor_to_rect(&m, primary.as_ref());
        (
            mr.scale,
            WorkRect {
                x: mr.work_x,
                y: mr.work_y,
                w: mr.work_w,
                h: mr.work_h,
            },
        )
    } else {
        (
            if cfg!(windows) { dpr } else { 1.0 },
            WorkRect {
                x: 0.0,
                y: 0.0,
                w: 1600.0,
                h: 900.0,
            },
        )
    };
    LayoutInfo {
        x: pos.x as f64 / div,
        y: pos.y as f64 / div,
        w: size.width as f64 / div,
        h: size.height as f64 / div,
        scale,
        work,
        monitors,
    }
}

#[tauri::command]
fn set_hit_mask(state: State<AppState>, window: WebviewWindow, request: tauri::ipc::Request<'_>) {
    let mask: Option<HitMask> = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            let hdr_u32 = |k: &str| -> u32 {
                request
                    .headers()
                    .get(k)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.trim().parse().ok())
                    .unwrap_or(0)
            };
            let w = hdr_u32("x-w");
            let h = hdr_u32("x-h");
            let n = (w as usize).saturating_mul(h as usize);
            let packed = request
                .headers()
                .get("x-packed")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.trim() == "1")
                .unwrap_or(false);
            if w > 0 && h > 0 && n <= 65536 {
                if packed || (bytes.len() == (n + 7) / 8 && bytes.len() < n) {
                    let mut cells = vec![0u8; n];
                    for (i, cell) in cells.iter_mut().enumerate() {
                        if let Some(&b) = bytes.get(i >> 3) {
                            *cell = (b >> (i & 7)) & 1;
                        }
                    }
                    Some(HitMask { w, h, cells })
                } else if bytes.len() == n {
                    Some(HitMask { w, h, cells: bytes.clone() })
                } else {
                    None
                }
            } else {
                None
            }
        }
        tauri::ipc::InvokeBody::Json(val) => {
            let w = val.get("w").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let h = val.get("h").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let n = (w as usize).saturating_mul(h as usize);
            if w > 0 && h > 0 && n <= 65536 {
                let cells: Vec<u8> = val
                    .get("cells")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .map(|x| if x.as_u64().unwrap_or(0) != 0 { 1 } else { 0 })
                            .collect()
                    })
                    .unwrap_or_default();
                Some(HitMask { w, h, cells })
            } else {
                None
            }
        }
    };
    if let Some(hm) = mask {
        if let Ok(mut m) = state.hit.lock() {
            m.insert(window.label().to_string(), hm);
            state.hit_dirty.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
fn set_ignore_cursor(window: WebviewWindow, ignore: bool) {
    let _ = window.set_ignore_cursor_events(ignore);
}

#[tauri::command]
fn set_dragging(state: State<AppState>, window: WebviewWindow, on: bool) {
    if let Ok(mut m) = state.dragging.lock() {
        m.insert(window.label().to_string(), on);
    }
}

#[tauri::command]
fn show_pet(window: WebviewWindow, show: bool) {
    if show {
        let _ = window.set_always_on_top(true);
        let _ = window.set_focusable(false);
        #[cfg(windows)]
        let prev = platform::foreground();
        let _ = window.show();
        #[cfg(windows)]
        {
            platform::set_pet_visible(true);
            platform::restore_foreground(prev);
            if let Ok(hwnd) = window.hwnd() {
                platform::ensure_above_taskbar(hwnd.0 as isize, None, platform::taskbar_guard());
            }
        }
    } else {
        let _ = window.hide();
    }
}

/// 显示 / 隐藏所有桌宠窗口（主窗口的隐藏快捷键对多只大壮一起生效）
#[tauri::command]
fn set_pets_hidden(app: AppHandle, state: State<AppState>, hidden: bool) {
    #[cfg(windows)]
    platform::set_pet_visible(!hidden);
    #[cfg(windows)]
    let prev = if !hidden { platform::foreground() } else { 0 };
    #[cfg(windows)]
    let pin_top = state.pin_topmost.load(Ordering::Relaxed);
    #[cfg(not(windows))]
    let _ = &state;
    for (label, win) in app.webview_windows() {
        if !label.starts_with("pet") {
            continue;
        }
        if hidden {
            let _ = win.hide();
        } else {
            let _ = win.set_always_on_top(true);
            let _ = win.set_focusable(false);
            let _ = win.show();
        }
    }
    // 隐藏桌宠连设置面板与角色助手一并隐藏；显示时按隐藏前状态恢复
    // （隐藏前没开的不会被弹出来）。直接 hide/show 保留窗口与前端状态，
    // 不走面板的闲置销毁路径，恢复即原样。
    if hidden {
        if let Some(panel) = app.get_webview_window("panel") {
            let was = panel.is_visible().unwrap_or(false);
            state.panel_hidden_with_pet.store(was, Ordering::SeqCst);
            if was {
                let _ = panel.hide();
            }
        }
        if let Some(cal) = app.get_webview_window("calibrator") {
            let was = cal.is_visible().unwrap_or(false);
            state.calibrator_hidden_with_pet.store(was, Ordering::SeqCst);
            if was {
                let _ = cal.hide();
            }
        }
    } else {
        if state.panel_hidden_with_pet.swap(false, Ordering::SeqCst) {
            if let Some(panel) = app.get_webview_window("panel") {
                let _ = panel.show();
                let _ = panel.set_focus();
            }
        }
        if state.calibrator_hidden_with_pet.swap(false, Ordering::SeqCst) {
            if let Some(cal) = app.get_webview_window("calibrator") {
                let _ = cal.show();
                let _ = cal.set_focus();
            }
        }
    }
    #[cfg(windows)]
    if !hidden {
        platform::restore_foreground(prev);
        let guard = platform::taskbar_guard();
        for (label, win) in app.webview_windows() {
            if !label.starts_with("pet") {
                continue;
            }
            if let Ok(hwnd) = win.hwnd() {
                if pin_top {
                    platform::ensure_pin_topmost(hwnd.0 as isize, None);
                } else {
                    platform::ensure_above_taskbar(hwnd.0 as isize, None, guard);
                }
            }
        }
    }
}

#[tauri::command]
fn cursor_pos() -> Option<(f64, f64)> {
    platform::cursor_desktop()
}

const SOCK_BOX: f64 = 180.0; // 与 sock.js BOX 同步,命中特效大窗

static SOCK_GEN: AtomicU64 = AtomicU64::new(0);
static SOCK_BUILD_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();
static PANEL_BUILD_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();
static CALIBRATOR_BUILD_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();
static FX_BUILD_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();
static SHOT_BUILD_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();

fn encode_query_val(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn build_hidden_sock_window(app: &AppHandle, state: &AppState) -> Result<WebviewWindow, String> {
    state.sock_ready.store(false, Ordering::SeqCst);
    let build_once = || {
        WebviewWindowBuilder::new(app, "sock", WebviewUrl::App("sock.html".into()))
            .title("sock")
            .transparent(true)
            .decorations(false)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focusable(false)
            .visible(false)
            .inner_size(SOCK_BOX, SOCK_BOX)
            .build()
    };
    let built = match build_once() {
        Ok(w) => w,
        Err(first_err) => {
            std::thread::sleep(Duration::from_millis(80));
            if let Some(existing) = app.get_webview_window("sock") {
                existing
            } else {
                build_once().map_err(|e| format!("{first_err}; {e}"))?
            }
        }
    };
    let _ = built.set_ignore_cursor_events(true);
    Ok(built)
}

#[tauri::command]
async fn sock_prepare(
    app: AppHandle,
    state: State<'_, AppState>,
    skin: String,
    sprite_url: Option<String>,
    sprite_urls: Option<Vec<String>>,
) -> Result<(), String> {
    let _g = async_lock(&SOCK_BUILD_LOCK).lock().await;
    state.sock_hide_gen.fetch_add(1, Ordering::SeqCst);
    let preload = serde_json::json!({
        "skin": skin,
        "spriteUrl": sprite_url,
        "spriteUrls": sprite_urls
    });
    let existed = app.get_webview_window("sock").is_some();
    if !existed {
        let _ = build_hidden_sock_window(&app, &state)?;
    }
    let is_ready = existed && state.sock_ready.load(Ordering::SeqCst);
    if !is_ready {
        if let Ok(mut pre) = state.pending_sock_preload.lock() {
            *pre = Some(preload.clone());
        }
    }
    let _ = app.emit_to("sock", "sock-preload", preload);
    Ok(())
}

#[tauri::command]
async fn sock_start(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    x0: f64,
    y0: f64,
    tx: f64,
    ty: f64,
    scale: f64,
    skin: String,
    _sock_black: Option<bool>,
    sprite_url: Option<String>,
    sprite_urls: Option<Vec<String>>,
    fly_dur: Option<f64>,
) -> Result<u64, String> {
    // 先取建窗锁，避免重叠调用之间交错写 owner / pending_sock
    let _g = async_lock(&SOCK_BUILD_LOCK).lock().await;
    // 来源仲裁（M17）：记录发起窗口与代次，后到者接管单 sock 窗口，
    // 先到者的 hide/move 带旧代次会被忽略，不误关接管者的飞袜
    let gen = SOCK_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    state.sock_hide_gen.fetch_add(1, Ordering::SeqCst);
    let source = window.label().to_string();
    let payload = serde_json::json!({
        "x0": x0, "y0": y0, "tx": tx, "ty": ty,
        "scale": scale, "skin": skin,
        "spriteUrl": sprite_url, "spriteUrls": sprite_urls,
        "flyDur": fly_dur.filter(|v| v.is_finite() && *v > 0.0),
        "source": source, "gen": gen
    });
    if let Ok(mut owner) = state.sock_owner.lock() {
        *owner = Some((source, gen));
    }
    if let Ok(mut pre) = state.pending_sock_preload.lock() {
        *pre = None;
    }
    if let Ok(mut pending) = state.pending_sock.lock() {
        *pending = Some(payload.clone());
    }
    let existed = app.get_webview_window("sock").is_some();
    let sock = if let Some(w) = app.get_webview_window("sock") {
        w
    } else {
        build_hidden_sock_window(&app, &state)?
    };
    let mons = collect_monitors_cached(&sock, Some(&state));
    let mon_scale = monitor_for_point(&mons, x0, y0)
        .map(|m| m.scale)
        .unwrap_or_else(|| if cfg!(windows) { sock.scale_factor().unwrap_or(1.0) } else { 1.0 });
    let half = (SOCK_BOX * mon_scale) * 0.5;
    apply_rect_on_window(&sock, Some(&state), x0 - half, y0 - half, SOCK_BOX, SOCK_BOX);
    let _ = sock.set_always_on_top(true);
    let _ = sock.set_focusable(false);
    let _ = sock.set_ignore_cursor_events(true);
    #[cfg(windows)]
    {
        if let Ok(hwnd) = sock.hwnd() {
            let h = hwnd.0 as isize;
            platform::set_sock_hwnd(h);
            let sock_c = sock.clone();
            let _ = sock.run_on_main_thread(move || {
                platform::show_window_no_activate(h, true, true);
                let _ = sock_c.set_ignore_cursor_events(true);
            });
        } else {
            let _ = sock.show();
        }
    }
    #[cfg(not(windows))]
    {
        let _ = sock.show();
    }
    let is_ready = existed && state.sock_ready.load(Ordering::SeqCst);
    let _ = app.emit_to("sock", "sock-fly", payload);
    if is_ready {
        // 窗口已就绪、emit 已投递：清 pending，防窗口异常重载时重放旧飞袜；
        // 刚建窗或页面尚未 take_pending 时保留 pending，避免丢失第二次起飞事件
        if let Ok(mut pending) = state.pending_sock.lock() {
            *pending = None;
        }
    }
    Ok(gen)
}

#[tauri::command]
fn sock_take_pending(state: State<AppState>) -> Option<serde_json::Value> {
    state.sock_ready.store(true, Ordering::SeqCst);
    state.pending_sock.lock().ok().and_then(|mut s| s.take())
}

#[tauri::command]
fn sock_take_preload(state: State<AppState>) -> Option<serde_json::Value> {
    state.pending_sock_preload.lock().ok().and_then(|mut s| s.take())
}

#[tauri::command]
fn sock_move(
    app: AppHandle,
    state: State<AppState>,
    window: WebviewWindow,
    cx: f64,
    cy: f64,
    gen: Option<u64>,
) {
    // 仲裁：sock 窗口自身带当前代次才可移动；桌宠窗口只有 owner 可移动
    if let Ok(owner) = state.sock_owner.lock() {
        if let Some((label, cur_gen)) = owner.as_ref() {
            let is_sock = window.label() == "sock";
            if gen.map_or(false, |g| g != *cur_gen) {
                return;
            }
            if !is_sock && window.label() != label {
                return;
            }
        }
    }
    if let Some(sock) = app.get_webview_window("sock") {
        let mons = collect_monitors_cached(&sock, Some(&state));
        let mon_scale = monitor_for_point(&mons, cx, cy)
            .map(|m| m.scale)
            .unwrap_or_else(|| if cfg!(windows) { sock.scale_factor().unwrap_or(1.0) } else { 1.0 });
        let half = (SOCK_BOX * mon_scale) * 0.5;
        apply_rect_on_window(&sock, Some(&state), cx - half, cy - half, SOCK_BOX, SOCK_BOX);
    }
}

#[tauri::command]
fn sock_hide(
    app: AppHandle,
    state: State<AppState>,
    window: WebviewWindow,
    gen: Option<u64>,
) {
    // 仲裁（M17）：只有 owner 桌宠或 sock 窗口自身（代次匹配时）可隐藏；
    // 一只大壮提醒取消的 sockHide 不再关掉另一只正在飞的袜子。
    // 无 owner 记录时放行（兼容旧调用/异常残留清理）。
    if let Ok(mut owner) = state.sock_owner.lock() {
        if let Some((label, cur_gen)) = owner.clone() {
            if gen.map_or(false, |g| g != cur_gen) {
                return;
            }
            if window.label() != "sock" && window.label() != label {
                return;
            }
            *owner = None;
        }
    }
    if let Ok(mut pending) = state.pending_sock.lock() {
        *pending = None;
    }
    if let Some(sock) = app.get_webview_window("sock") {
        let _ = sock.hide();
        platform::set_sock_hwnd(0);
        let hide_gen = state.sock_hide_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let h = app.clone();
        std::thread::spawn(move || {
            // 热缓存 90 秒：4 秒销毁会让每次自动轮播首发都冷建 WebView，
            // 飞行被页面加载延迟推入第二循环（观感为第一轮没扔）
            std::thread::sleep(Duration::from_secs(90));
            tauri::async_runtime::block_on(async move {
                let _g = async_lock(&SOCK_BUILD_LOCK).lock().await;
                let st = h.state::<AppState>();
                if st.sock_hide_gen.load(Ordering::SeqCst) == hide_gen {
                    if let Some(w) = h.get_webview_window("sock") {
                        if !w.is_visible().unwrap_or(false) {
                            st.sock_ready.store(false, Ordering::SeqCst);
                            platform::set_sock_hwnd(0);
                            let _ = w.destroy();
                        }
                    }
                }
            });
        });
    }
}

#[tauri::command]
async fn open_panel(app: AppHandle, state: State<'_, AppState>, page: String) -> Result<(), String> {
    let _g = async_lock(&PANEL_BUILD_LOCK).lock().await;
    let pet = app.get_webview_window("pet");
    let primary = pet
        .as_ref()
        .and_then(|p| p.primary_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let pet_mon = pet
        .as_ref()
        .and_then(|p| p.current_monitor().ok().flatten())
        .or_else(|| primary.clone());

    let (wx, wy, ww, wh, cs) = if let Some(ref m) = pet_mon {
        let mr = monitor_to_rect(m, primary.as_ref());
        (mr.work_x, mr.work_y, mr.work_w, mr.work_h, mr.scale)
    } else {
        (0.0, 0.0, 1600.0, 900.0, 1.0)
    };

    let margin = 4.0 * cs;
    let max_pw_log = ((ww - margin * 2.0) / cs).max(320.0);
    let max_ph_log = ((wh - margin * 2.0) / cs).max(360.0);
    let cfg_text = config::read(state.cfg_path());
    let saved_w = config::ini_get(&cfg_text, "pet", "panel_w").and_then(|s| s.parse::<f64>().ok());
    let saved_h = config::ini_get(&cfg_text, "pet", "panel_h").and_then(|s| s.parse::<f64>().ok());
    let saved_x = config::ini_get(&cfg_text, "pet", "panel_x")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| *v > -10000.0 && *v < 50000.0);
    let saved_y = config::ini_get(&cfg_text, "pet", "panel_y")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| *v > -10000.0 && *v < 50000.0);
    let has_saved_pos = saved_x.is_some() && saved_y.is_some();
    let all_mons = pet.as_ref().map(|p| collect_monitors(p)).unwrap_or_default();
    let est_w = saved_w.unwrap_or(780.0).max(680.0);
    // 默认高度加高到外观页基本一屏放下、尽量不滚动；小屏由下方工作区钳制不超屏
    let est_h = saved_h.unwrap_or(860.0).max(520.0);
    let target_mon = if has_saved_pos {
        if let (Some(sx), Some(sy)) = (saved_x, saved_y) {
            // 先按物理左上角匹配所在显示器（避免异构 DPI 场景用未知候选屏 scale 错算中心点），
            // 命中后再以该屏 scale 计算中心点复核跨屏停靠归属，最后才回退到 ±16px 边缘容差
            let origin_mon = all_mons
                .iter()
                .find(|m| sx >= m.x && sx < m.x + m.w && sy >= m.y && sy < m.y + m.h);
            if let Some(m) = origin_mon {
                let cx = sx + est_w * m.scale * 0.5;
                let cy = sy + est_h * m.scale * 0.5;
                all_mons
                    .iter()
                    .find(|cand| cx >= cand.x && cx < cand.x + cand.w && cy >= cand.y && cy < cand.y + cand.h)
                    .or(Some(m))
            } else {
                all_mons.iter().find(|m| {
                    sx >= m.x - 16.0 && sx < m.x + m.w + 16.0 && sy >= m.y - 16.0 && sy < m.y + m.h + 16.0
                })
            }
        } else {
            None
        }
    } else {
        None
    };
    let target_mon_scale = target_mon.map(|m| m.scale).unwrap_or(cs);
    let target_max_pw_log = target_mon
        .map(|m| ((m.work_w - margin * 2.0) / m.scale).max(680.0))
        .unwrap_or(max_pw_log);
    let target_max_ph_log = target_mon
        .map(|m| ((m.work_h - margin * 2.0) / m.scale).max(520.0))
        .unwrap_or(max_ph_log);
    let pw_log = est_w.min(target_max_pw_log);
    let ph_log = est_h.min(target_max_ph_log);
    let pw = pw_log * target_mon_scale;
    let ph = ph_log * target_mon_scale;

    let mut px = saved_x.unwrap_or(wx + (ww - pw) * 0.5);
    let mut py = saved_y.unwrap_or(wy + (wh - ph) * 0.5);

    if !has_saved_pos { if let Some(p) = pet.as_ref() {
        let div = if cfg!(windows) {
            1.0
        } else {
            p.scale_factor().unwrap_or(1.0)
        };
        if let (Ok(pos), Ok(size)) = (p.outer_position(), p.outer_size()) {
            let x = pos.x as f64 / div;
            let y = pos.y as f64 / div;
            let w = size.width as f64 / div;
            let h = size.height as f64 / div;
            px = x + w * 0.5 - pw * 0.5;
            py = y - ph - margin;
            if py < wy + margin {
                // 桌宠保持置顶，不与设置面板互相压盖：顶部放不下时依次尝试下方 / 右侧 / 左侧
                if y + h + margin + ph <= wy + wh - margin {
                    py = y + h + margin;
                } else if x + w + margin + pw <= wx + ww - margin {
                    px = x + w + margin;
                    py = y + h * 0.5 - ph * 0.5;
                } else if x - margin - pw >= wx + margin {
                    px = x - margin - pw;
                    py = y + h * 0.5 - ph * 0.5;
                } else {
                    py = y + h - 40.0 * cs;
                }
            }
        }
    }

    }
    // 已保存位置若仍落在任一显示器工作区内则原样保留（多屏记忆），否则钳制到桌宠所在屏
    let saved_on_screen = has_saved_pos && all_mons.iter().any(|m| {
        let ix = (px + pw).min(m.work_x + m.work_w) - px.max(m.work_x);
        let iy = (py + ph).min(m.work_y + m.work_h) - py.max(m.work_y);
        ix >= 100.0 && iy >= 40.0
    });
    if !saved_on_screen {
        let min_x = wx + margin;
        let max_x = (wx + ww - pw - margin).max(min_x);
        let min_y = wy + margin;
        let max_y = (wy + wh - ph - margin).max(min_y);
        px = px.clamp(min_x, max_x);
        py = py.clamp(min_y, max_y);
    }

    state.panel_hide_gen.fetch_add(1, Ordering::SeqCst);
    let panel = if let Some(p) = app.get_webview_window("panel") {
        p
    } else {
        let url = format!("panel.html?page={}", encode_query_val(&page));
        let build_once = || {
            WebviewWindowBuilder::new(&app, "panel", WebviewUrl::App(url.clone().into()))
                .title("大壮 · 设置")
                .transparent(false)
                .decorations(true)
                .shadow(true)
                .resizable(true)
                .maximizable(true)
                .minimizable(true)
                .min_inner_size(680.0, 520.0)
                .skip_taskbar(false)
                .always_on_top(false)
                .focused(true)
                .visible(false)
                .inner_size(pw_log, ph_log)
                .build()
        };
        let built = match build_once() {
            Ok(w) => w,
            Err(first_err) => {
                // 上一个 panel 可能正处于异步 destroy 收尾阶段，短暂等待后重试一次
                std::thread::sleep(Duration::from_millis(80));
                if let Some(existing) = app.get_webview_window("panel") {
                    existing
                } else {
                    build_once().map_err(|e| format!("打开设置窗口失败: {first_err}; {e}"))?
                }
            }
        };
        let _ = built.set_ignore_cursor_events(false);
        built
    };

    apply_rect_on_window(&panel, Some(&state), px, py, pw_log, ph_log);
    // 设置页面不需要始终置顶，桌宠本体始终保持置顶（不被任务栏或普通窗口遮挡）
    let _ = panel.set_always_on_top(false);
    let _ = panel.unminimize();
    let _ = panel.show();
    // 跨屏打开面板时 WM_DPICHANGED 可能在 show 前后改写大小/位置，再同步一次确保贴合
    apply_rect_on_window(&panel, Some(&state), px, py, pw_log, ph_log);
    #[cfg(windows)]
    if let Ok(hwnd) = panel.hwnd() {
        let h = hwnd.0 as isize;
        // 同步拉前：run_on_main_thread 异步排队会与紧随的 set_focus 竞态，
        // 面板已打开在其它窗口后方时右键重开不置顶
        platform::bring_window_to_front(h);
    }
    let _ = panel.set_focus();
    let open_payload = serde_json::json!({ "page": page });
    let _ = app.emit_to("panel", "panel-open", open_payload.clone());
    for (label, w) in app.webview_windows() {
        if label.starts_with("pet") {
            let _ = w.emit("panel-open", open_payload.clone());
        }
    }
    Ok(())
}

#[tauri::command]
fn set_panel_title(app: AppHandle, title: String) {
    // 设置页窗口标题与当前角色名字一致；托盘与 app 名字不变
    if let Some(panel) = app.get_webview_window("panel") {
        let _ = panel.set_title(&title);
    }
}

#[tauri::command]
fn close_panel(app: AppHandle) {
    hide_panel_restore(&app);
}

#[tauri::command]
fn set_panel_prefill(state: State<AppState>, text: String) {
    if let Ok(mut g) = state.pending_remind_prefill.lock() {
        let t = text.trim().to_string();
        *g = if t.is_empty() { None } else { Some(t) };
    }
}

#[tauri::command]
fn take_panel_prefill(state: State<AppState>) -> Option<String> {
    state
        .pending_remind_prefill
        .lock()
        .ok()
        .and_then(|mut g| g.take())
}

fn try_bind_shortcut(app: &AppHandle, accel: &str, event_name: &'static str) -> bool {
    if accel.trim().is_empty() {
        return false;
    }
    let gs = app.global_shortcut();
    let handle = app.clone();
    gs.on_shortcut(accel, move |_app, _shortcut, event| {
        if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
            // 只发主宠：多只大壮时不广播，避免每只都响应隐藏/截图
            if let Some(pet) = handle.get_webview_window("pet") {
                let _ = pet.emit(event_name, serde_json::json!({}));
            }
        }
    })
    .is_ok()
}

/// 隐藏/截图热键共用注册逻辑：注册前先注销旧键，空 accel 表示禁用（注销并成功），
/// 与当前键相同且已注册直接成功，失败时恢复旧键。
fn register_shortcut_slot(
    app: &AppHandle,
    slot: &Mutex<String>,
    accel: &str,
    event_name: &'static str,
) -> bool {
    let prev = slot.lock().ok().map(|g| g.clone()).unwrap_or_default();
    let gs = app.global_shortcut();
    if accel.trim().is_empty() {
        if !prev.is_empty() {
            let _ = gs.unregister(prev.as_str());
        }
        if let Ok(mut g) = slot.lock() {
            *g = String::new();
        }
        return true;
    }
    if prev == accel && gs.is_registered(accel) {
        return true;
    }
    // 只注销自己这一个快捷键：其它全局快捷键不能被连坐清掉
    if !prev.is_empty() {
        let _ = gs.unregister(prev.as_str());
    }
    if try_bind_shortcut(app, accel, event_name) {
        if let Ok(mut g) = slot.lock() {
            *g = accel.to_string();
        }
        return true;
    }
    if !prev.is_empty() && prev != accel && try_bind_shortcut(app, &prev, event_name) {
        if let Ok(mut g) = slot.lock() {
            *g = prev;
        }
    } else if let Ok(mut g) = slot.lock() {
        *g = String::new();
    }
    false
}

fn register_hotkey_impl(app: &AppHandle, state: Option<&AppState>, accel: &str) -> bool {
    match state {
        Some(st) => register_shortcut_slot(app, &st.hotkey, accel, "hotkey"),
        None => try_bind_shortcut(app, accel, "hotkey"),
    }
}

#[tauri::command]
fn register_hotkey(app: AppHandle, state: State<AppState>, accel: String) -> bool {
    register_hotkey_impl(&app, Some(&state), &accel)
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    let manager = app.autolaunch();
    let res = if on { manager.enable() } else { manager.disable() };
    // 返回系统实际状态，前端能发现与预期不一致
    res.is_ok() && manager.is_enabled().unwrap_or(on) == on
}

// 在线更新地址固定内置，不再暴露给用户配置
const UPDATE_URL: &str = "https://kejiruanku.cc.cd/dazhuang/latest.json";

#[tauri::command]
async fn check_update(state: State<'_, AppState>) -> Result<Option<updater::UpdateInfo>, String> {
    let text = config::read(state.cfg_path());
    let proxy_mode = config::ini_get(&text, "pet", "proxy_mode").unwrap_or_else(|| "system".to_string());
    let proxy_url = config::ini_get(&text, "pet", "proxy_url").unwrap_or_default();
    updater::set_proxy(proxy_mode, proxy_url);
    let beta = config::ini_get(&text, "pet", "beta_update").as_deref() == Some("1");
    let custom = config::ini_get(&text, "pet", "update_url").unwrap_or_default();
    let info = tauri::async_runtime::spawn_blocking(move || {
        // 测试版更新开关（默认关闭）：打开后只检查 LOWERTOP/DeskBoy 仓库的
        // 最新发行版/预发行版，详见 updater.rs 中 BETA_REPO_API 的注释，
        // 该地址不得改到其他仓库。
        if beta {
            updater::check_beta(app_version())
        } else {
            let url = if custom.trim().is_empty() {
                UPDATE_URL
            } else {
                custom.trim()
            };
            updater::check(url, app_version())
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    if let Ok(mut slot) = state.update.lock() {
        *slot = info.clone();
    }
    Ok(info)
}

#[tauri::command]
async fn download_update(app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    let text = config::read(state.cfg_path());
    let proxy_mode = config::ini_get(&text, "pet", "proxy_mode").unwrap_or_else(|| "system".to_string());
    let proxy_url = config::ini_get(&text, "pet", "proxy_url").unwrap_or_default();
    updater::set_proxy(proxy_mode, proxy_url);
    let info = {
        let slot = state.update.lock().map_err(|e| e.to_string())?;
        slot.clone().ok_or_else(|| "请先检查更新".to_string())?
    };
    let app_c = app.clone();
    let path = tauri::async_runtime::spawn_blocking(move || updater::download(&app_c, &info))
        .await
        .map_err(|e| e.to_string())??;
    let canon = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
    if let Ok(mut vp) = state.verified_installer_path.lock() {
        *vp = Some(canon.clone());
    }
    let clean = updater::strip_verbatim(&canon);
    let _ = app.emit_to("panel", "download-done", serde_json::json!({ "path": clean }));
    Ok(clean)
}

#[tauri::command]
fn install_update(app: AppHandle, state: State<AppState>, path: String) -> Result<(), String> {
    // 只接受本会话经过 download_update 校验且在下载目录内的安装包
    let dir = std::env::temp_dir().join("dazhuang-update");
    let canon = std::fs::canonicalize(&path).map_err(|_| "安装包不存在".to_string())?;
    let dir_canon = std::fs::canonicalize(&dir).map_err(|_| "安装包不存在".to_string())?;
    if !canon.starts_with(&dir_canon) {
        return Err("安装包路径不在更新下载目录内，已拒绝".into());
    }
    let verified = state
        .verified_installer_path
        .lock()
        .ok()
        .and_then(|g| g.clone());
    if verified.as_ref() != Some(&canon) {
        return Err("安装包未经过本会话下载校验，已拒绝".into());
    }
    let clean = updater::strip_verbatim(&canon);
    updater::install(&app, &clean)
}

#[tauri::command]
fn list_characters(state: State<AppState>) -> Vec<characters::CharacterEntry> {
    characters::list_characters(state.chars_dir())
}

#[tauri::command]
async fn import_character_folder(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Option<characters::CharacterEntry>, String> {
    let app_c = app.clone();
    let win_c = window.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let builder = app_c
            .dialog()
            .file()
            .set_title("选择角色文件夹（含 character.json 或纯图片目录）")
            .set_parent(&win_c);
        builder.blocking_pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let chars_dir = state.chars_dir().clone();
    let entry = tauri::async_runtime::spawn_blocking(move || {
        characters::import_from_folder(&chars_dir, &path)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("characters-changed", serde_json::json!({ "id": entry.id }));
    Ok(Some(entry))
}

#[tauri::command]
async fn import_character_zip(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Option<characters::CharacterEntry>, String> {
    let app_c = app.clone();
    let win_c = window.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let builder = app_c
            .dialog()
            .file()
            .set_title("选择角色包 (.zip / .deskboy)")
            .add_filter("角色压缩包", &["zip", "deskboy"])
            .set_parent(&win_c);
        builder.blocking_pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let chars_dir = state.chars_dir().clone();
    let entry = tauri::async_runtime::spawn_blocking(move || {
        characters::import_from_zip(&chars_dir, &path)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("characters-changed", serde_json::json!({ "id": entry.id }));
    Ok(Some(entry))
}

#[tauri::command]
async fn create_character(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
) -> Result<Option<characters::CharacterEntry>, String> {
    let app_c = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app_c
            .dialog()
            .file()
            .set_title("选择至少一张初始角色图片（支持多选）")
            .add_filter("图片或动图", &["png", "gif", "webp", "jpg", "jpeg"]);
        if let Some(panel) = app_c.get_webview_window("panel") {
            builder = builder.set_parent(&panel);
        }
        builder.blocking_pick_files()
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Some(panel) = app.get_webview_window("panel") {
        let _ = panel.set_focus();
    }
    let Some(fps) = picked else {
        return Ok(None);
    };
    let mut paths = Vec::new();
    for fp in fps {
        let pb = fp.into_path().map_err(|e| e.to_string())?;
        characters::allow_picked_action_path(&pb);
        paths.push(pb);
    }
    let chars_dir = state.chars_dir().clone();
    let entry = tauri::async_runtime::spawn_blocking(move || {
        characters::create_blank_character(&chars_dir, &name, paths)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("characters-changed", serde_json::json!({ "id": entry.id }));
    Ok(Some(entry))
}

#[tauri::command]
async fn pick_action_files(
    app: AppHandle,
    multiple: bool,
) -> Result<Vec<String>, String> {
    let app_c = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<String>, String> {
        let mut builder = app_c
            .dialog()
            .file()
            .set_title("选择动作图片或动图")
            .add_filter("图片或动图", &["png", "gif", "webp", "jpg", "jpeg"]);
        if let Some(panel) = app_c.get_webview_window("panel") {
            builder = builder.set_parent(&panel);
        }
        if multiple {
            match builder.blocking_pick_files() {
                Some(fps) => {
                    let mut out = Vec::new();
                    for fp in fps {
                        let pb = fp.into_path().map_err(|e| e.to_string())?;
                        characters::allow_picked_action_path(&pb);
                        out.push(pb.to_string_lossy().to_string());
                    }
                    Ok(out)
                }
                None => Ok(Vec::new()),
            }
        } else {
            match builder.blocking_pick_file() {
                Some(fp) => {
                    let pb = fp.into_path().map_err(|e| e.to_string())?;
                    characters::allow_picked_action_path(&pb);
                    Ok(vec![pb.to_string_lossy().to_string()])
                }
                None => Ok(Vec::new()),
            }
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    // 对话框关闭后焦点先回 panel，避免失焦隐藏把 modal 关掉、已选图片丢失
    if let Some(panel) = app.get_webview_window("panel") {
        let _ = panel.set_focus();
    }
    Ok(result)
}

#[tauri::command]
fn upsert_character_action(
    app: AppHandle,
    state: State<AppState>,
    char_id: String,
    action: serde_json::Value,
    frame_sources: Vec<String>,
    closed_source: Option<String>,
    projectile_source: Option<String>,
    bindings_patch: Option<HashMap<String, bool>>,
) -> Result<characters::CharacterEntry, String> {
    let entry = characters::upsert_action(
        state.chars_dir(),
        &char_id,
        action,
        frame_sources,
        closed_source,
        projectile_source,
        bindings_patch,
    )?;
    let _ = app.emit("characters-changed", serde_json::json!({ "id": char_id }));
    Ok(entry)
}

#[tauri::command]
fn delete_character_action(
    app: AppHandle,
    state: State<AppState>,
    char_id: String,
    action_id: String,
) -> Result<characters::CharacterEntry, String> {
    let entry = characters::delete_action(state.chars_dir(), &char_id, &action_id)?;
    let _ = app.emit("characters-changed", serde_json::json!({ "id": char_id }));
    Ok(entry)
}

#[tauri::command]
fn save_character_manifest(
    app: AppHandle,
    state: State<AppState>,
    char_id: String,
    manifest: serde_json::Value,
) -> Result<characters::CharacterEntry, String> {
    let entry = characters::save_manifest(state.chars_dir(), &char_id, manifest)?;
    let _ = app.emit("characters-changed", serde_json::json!({ "id": char_id }));
    Ok(entry)
}

#[tauri::command]
async fn save_character_asset(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<characters::CharacterEntry, String> {
    let (char_id, rel_path, emit_event, bytes) = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => {
            let hdr_str = |k: &str| -> String {
                request
                    .headers()
                    .get(k)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| decode_percent(s.trim()))
                    .unwrap_or_default()
            };
            let emit_ev = request
                .headers()
                .get("x-emit-event")
                .and_then(|v| v.to_str().ok())
                .map(|s| !matches!(s.trim(), "0" | "false"))
                .unwrap_or(true);
            (hdr_str("x-char-id"), hdr_str("x-rel-path"), emit_ev, raw.clone())
        }
        tauri::ipc::InvokeBody::Json(val) => {
            let cid = val.get("charId").or_else(|| val.get("char_id")).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let rel = val.get("relPath").or_else(|| val.get("rel_path")).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let emit_ev = val.get("emitEvent").or_else(|| val.get("emit_event")).and_then(|v| v.as_bool()).unwrap_or(true);
            let b: Vec<u8> = val
                .get("bytes")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect())
                .unwrap_or_default();
            (cid, rel, emit_ev, b)
        }
    };
    if char_id.is_empty() || rel_path.is_empty() {
        return Err("缺少角色或资源路径参数".into());
    }
    let dir = state.chars_dir().clone();
    let cid = char_id.clone();
    let entry = tauri::async_runtime::spawn_blocking(move || {
        characters::save_asset_bytes(&dir, &cid, &rel_path, &bytes)
    })
    .await
    .map_err(|e| e.to_string())??;
    if emit_event {
        let _ = app.emit("characters-changed", serde_json::json!({ "id": char_id }));
    }
    Ok(entry)
}

#[tauri::command]
async fn delete_character_asset(
    app: AppHandle,
    state: State<'_, AppState>,
    char_id: String,
    rel_path: String,
    emit_event: Option<bool>,
) -> Result<characters::CharacterEntry, String> {
    let dir = state.chars_dir().clone();
    let cid = char_id.clone();
    let entry = tauri::async_runtime::spawn_blocking(move || {
        characters::delete_asset(&dir, &cid, &rel_path)
    })
    .await
    .map_err(|e| e.to_string())??;
    if emit_event.unwrap_or(true) {
        let _ = app.emit("characters-changed", serde_json::json!({ "id": char_id }));
    }
    Ok(entry)
}

#[tauri::command]
fn rename_character(
    app: AppHandle,
    state: State<AppState>,
    char_id: String,
    name: String,
) -> Result<characters::CharacterEntry, String> {
    let entry = characters::rename_character(state.chars_dir(), &char_id, &name)?;
    let _ = app.emit("characters-changed", serde_json::json!({ "id": char_id }));
    Ok(entry)
}

#[tauri::command]
fn delete_character(app: AppHandle, state: State<AppState>, char_id: String) -> Result<(), String> {
    characters::delete_character(state.chars_dir(), &char_id)?;
    let _ = app.emit("characters-changed", serde_json::json!({ "deleted": char_id }));
    Ok(())
}

#[tauri::command]
fn reset_builtin_character(app: AppHandle, state: State<AppState>) -> Result<(), String> {
    characters::reset_builtin_character(state.chars_dir())?;
    let _ = app.emit("characters-changed", serde_json::json!({ "reset": "dazhuang" }));
    Ok(())
}

#[tauri::command]
fn open_characters_dir(state: State<AppState>) -> Result<(), String> {
    characters::open_dir_in_os(state.chars_dir())
}

fn calibrator_prefs_path(config_path: &Path) -> PathBuf {
    config_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("calibrator_prefs.json")
}

fn read_export_dir(config_path: &Path) -> String {
    let Ok(raw) = std::fs::read_to_string(calibrator_prefs_path(config_path)) else {
        return String::new();
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return String::new();
    };
    let dir = val
        .get("export_dir")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if !dir.is_empty() && Path::new(&dir).is_dir() {
        dir
    } else {
        String::new()
    }
}

fn write_export_dir(config_path: &Path, dir: &str) -> Result<String, String> {
    let trimmed = dir.trim().to_string();
    if !trimmed.is_empty() && !Path::new(&trimmed).is_dir() {
        return Err("默认导出路径不存在或不是文件夹".to_string());
    }
    let p = calibrator_prefs_path(config_path);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut obj = std::fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if trimmed.is_empty() {
        obj.remove("export_dir");
    } else {
        obj.insert("export_dir".to_string(), serde_json::Value::String(trimmed.clone()));
    }
    let text = serde_json::to_string_pretty(&serde_json::Value::Object(obj))
        .map_err(|e| e.to_string())?;
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, text.as_bytes()).map_err(|e| e.to_string())?;
    if std::fs::rename(&tmp, &p).is_err() {
        std::fs::write(&p, text.as_bytes()).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(trimmed)
}

#[tauri::command]
fn get_export_dir(state: State<AppState>) -> String {
    read_export_dir(state.cfg_path())
}

#[tauri::command]
fn set_export_dir(state: State<AppState>, dir: String) -> Result<String, String> {
    write_export_dir(state.cfg_path(), &dir)
}

#[tauri::command]
async fn pick_export_dir(app: AppHandle, state: State<'_, AppState>) -> Result<Option<String>, String> {
    let cur = read_export_dir(state.cfg_path());
    let app_c = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app_c
            .dialog()
            .file()
            .set_title("选择角色助手默认导出文件夹");
        if !cur.is_empty() {
            builder = builder.set_directory(PathBuf::from(&cur));
        }
        if let Some(win) = app_c
            .get_webview_window("calibrator")
            .or_else(|| app_c.get_webview_window("panel"))
        {
            builder = builder.set_parent(&win);
        }
        builder.blocking_pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Some(win) = app
        .get_webview_window("calibrator")
        .or_else(|| app.get_webview_window("panel"))
    {
        let _ = win.set_focus();
    }
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let path_str = path.to_string_lossy().to_string();
    write_export_dir(state.cfg_path(), &path_str)?;
    Ok(Some(path_str))
}

#[tauri::command]
async fn save_export_file(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let (default_name, filter_name, filter_exts, bytes) = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => {
            let hdr_str = |k: &str| -> String {
                request
                    .headers()
                    .get(k)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| decode_percent(s.trim()))
                    .unwrap_or_default()
            };
            let exts: Vec<String> = hdr_str("x-filter-exts")
                .split(',')
                .map(|s| s.trim().trim_start_matches('.').to_string())
                .filter(|s| !s.is_empty())
                .collect();
            (
                hdr_str("x-default-name"),
                hdr_str("x-filter-name"),
                exts,
                raw.clone(),
            )
        }
        tauri::ipc::InvokeBody::Json(val) => {
            let dname = val
                .get("defaultName")
                .or_else(|| val.get("default_name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let fname = val
                .get("filterName")
                .or_else(|| val.get("filter_name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let exts = val
                .get("filterExts")
                .or_else(|| val.get("filter_exts"))
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            let b: Vec<u8> = val
                .get("bytes")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect())
                .unwrap_or_default();
            (dname, fname, exts, b)
        }
    };
    let cur_dir = read_export_dir(state.cfg_path());
    let app_c = app.clone();
    let dname_c = default_name.trim().to_string();
    let fname_c = filter_name.clone();
    let exts_c = filter_exts.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app_c
            .dialog()
            .file()
            .set_title("选择导出保存位置")
            .set_file_name(&dname_c);
        if !cur_dir.is_empty() {
            builder = builder.set_directory(PathBuf::from(&cur_dir));
        }
        let ext_refs: Vec<&str> = exts_c.iter().map(|s| s.as_str()).collect();
        if !ext_refs.is_empty() {
            builder = builder.add_filter(&fname_c, &ext_refs);
        }
        if let Some(win) = app_c
            .get_webview_window("calibrator")
            .or_else(|| app_c.get_webview_window("panel"))
        {
            builder = builder.set_parent(&win);
        }
        builder.blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Some(win) = app
        .get_webview_window("calibrator")
        .or_else(|| app.get_webview_window("panel"))
    {
        let _ = win.set_focus();
    }
    let Some(fp) = picked else {
        return Ok(None);
    };
    let mut path = fp.into_path().map_err(|e| e.to_string())?;
    if path.extension().is_none() {
        if let Some(first_ext) = filter_exts.first().filter(|s| !s.is_empty()) {
            path.set_extension(first_ext);
        }
    }
    let path_ret = path.to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = path.with_extension(format!(
            "{}.{}.tmp",
            path.extension().and_then(|e| e.to_str()).unwrap_or("dat"),
            std::process::id()
        ));
        std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
        if std::fs::rename(&tmp, &path).is_err() {
            std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&tmp);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(path_ret))
}

#[tauri::command]
async fn open_calibrator(app: AppHandle, state: State<'_, AppState>, char_id: Option<String>) -> Result<(), String> {
    state.calibrator_close_gen.fetch_add(1, Ordering::SeqCst);
    state.calibrator_closing.store(false, Ordering::SeqCst);
    let _g = async_lock(&CALIBRATOR_BUILD_LOCK).lock().await;
    if let Some(win) = app.get_webview_window("calibrator") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let _ = app.emit_to("calibrator", "calibrator-open", serde_json::json!({ "charId": char_id }));
        return Ok(());
    }
    let url = match char_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => format!("calibrator.html?char={}", encode_query_val(id)),
        None => "calibrator.html".to_string(),
    };
    let build_once = || {
        WebviewWindowBuilder::new(&app, "calibrator", WebviewUrl::App(url.clone().into()))
            // Windows 上 Tauri 默认接管 WebView2 拖放生成 DragDropEvent，
            // 会拦截前端 HTML5 拖放（动作列表拖拽排序、画布拖入文件均显示禁止光标）；
            // 角色助手只用 HTML5 拖放，不用 Tauri 拖放事件，必须关掉默认处理器。
            .disable_drag_drop_handler()
            .title("DeskBoy · 角色助手")
            .transparent(false)
            .decorations(true)
            .shadow(true)
            .resizable(true)
            .skip_taskbar(false)
            .always_on_top(false)
            .focused(true)
            .visible(true)
            .inner_size(1240.0, 780.0)
            .build()
    };
    let win = match build_once() {
        Ok(w) => w,
        Err(first_err) => {
            std::thread::sleep(Duration::from_millis(80));
            if let Some(existing) = app.get_webview_window("calibrator") {
                existing
            } else {
                build_once().map_err(|e| format!("打开角色助手失败: {first_err}; {e}"))?
            }
        }
    };
    let _ = win.set_focus();
    let _ = app.emit_to("calibrator", "calibrator-open", serde_json::json!({ "charId": char_id }));
    Ok(())
}

#[tauri::command]
fn destroy_calibrator(app: AppHandle, state: State<AppState>, gen: Option<u64>) {
    let cur = state.calibrator_close_gen.load(Ordering::SeqCst);
    if let Some(g) = gen {
        if g != cur {
            return;
        }
    }
    state.calibrator_close_gen.fetch_add(1, Ordering::SeqCst);
    state.calibrator_closing.store(false, Ordering::SeqCst);
    if let Some(win) = app.get_webview_window("calibrator") {
        let _ = win.destroy();
    }
}

// ---------- 特效覆盖层（圆环菜单 / 召唤动画） ----------
#[tauri::command]
async fn fx_show(app: AppHandle, state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    state.fx_hide_gen.fetch_add(1, Ordering::SeqCst);
    let _g = async_lock(&FX_BUILD_LOCK).lock().await;
    let win = if let Some(w) = app.get_webview_window("fx") {
        w
    } else {
        let build_once = || {
            WebviewWindowBuilder::new(&app, "fx", WebviewUrl::App("fx.html".into()))
                .title("大壮 · 特效")
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .focusable(false)
                .visible(false)
                .inner_size(200.0, 200.0)
                .build()
        };
        let built = match build_once() {
            Ok(w) => w,
            Err(first_err) => {
                std::thread::sleep(Duration::from_millis(80));
                if let Some(existing) = app.get_webview_window("fx") {
                    existing
                } else {
                    build_once().map_err(|e| format!("{first_err}; {e}"))?
                }
            }
        };
        let _ = built.set_ignore_cursor_events(true);
        built
    };
    let (x, y, w, h) = platform::virtual_screen().ok_or_else(|| "取不到屏幕范围".to_string())?;
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        platform::set_hwnd_rect(hwnd.0 as isize, x, y, w, h, true);
    } else {
        let _ = win.set_position(PhysicalPosition::new(x, y));
        let _ = win.set_size(tauri::PhysicalSize::new(w.max(1) as u32, h.max(1) as u32));
    }
    #[cfg(not(windows))]
    {
        let _ = win.set_position(LogicalPosition::new(x as f64, y as f64));
        let _ = win.set_size(LogicalSize::new(w.max(1) as f64, h.max(1) as f64));
    }
    let _ = win.set_always_on_top(true);
    let _ = win.set_focusable(false);
    win.show().map_err(|e| e.to_string())?;
    // 显示之后再设一次穿透：覆盖层必须完全不接收鼠标，否则松手事件会被它吃掉
    let _ = win.set_ignore_cursor_events(true);
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        let h = hwnd.0 as isize;
        platform::set_fx_hwnd(h);
        platform::bring_topmost_no_activate(h);
    }
    Ok(serde_json::json!({ "x": x, "y": y, "w": w, "h": h }))
}

#[tauri::command]
fn fx_hide(app: AppHandle, state: State<AppState>) {
    if let Ok(mut pending) = state.pending_fx.lock() {
        pending.clear();
    }
    platform::set_fx_hwnd(0);
    if let Some(win) = app.get_webview_window("fx") {
        let _ = win.hide();
        let hide_gen = state.fx_hide_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let h = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(4));
            tauri::async_runtime::block_on(async move {
                let _g = async_lock(&FX_BUILD_LOCK).lock().await;
                let st = h.state::<AppState>();
                if st.fx_hide_gen.load(Ordering::SeqCst) == hide_gen {
                    if let Some(w) = h.get_webview_window("fx") {
                        if !w.is_visible().unwrap_or(false) {
                            platform::set_fx_hwnd(0);
                            let _ = w.destroy();
                        }
                    }
                }
            });
        });
    }
}

/// 鼠标左键当前是否按住（圆环菜单打开期间用它判断松手，不依赖 pointerup 是否送达）
#[tauri::command]
fn lbutton_down() -> bool {
    platform::lbutton_down()
}

#[tauri::command]
fn fx_send(app: AppHandle, state: State<AppState>, payload: serde_json::Value) {
    if let Ok(mut q) = state.pending_fx.lock() {
        let typ = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if typ == "clear" {
            let layer = payload.get("layer").and_then(|v| v.as_str()).unwrap_or("");
            if layer == "ring" {
                q.retain(|p| p.get("type").and_then(|v| v.as_str()) != Some("ring"));
            } else if layer == "fx" {
                q.retain(|p| p.get("type").and_then(|v| v.as_str()) == Some("ring"));
            } else {
                q.clear();
            }
        } else {
            let is_ring = typ == "ring";
            q.retain(|p| (p.get("type").and_then(|v| v.as_str()) == Some("ring")) != is_ring);
            q.push(payload.clone());
        }
    }
    let _ = app.emit_to("fx", "fx-cmd", payload);
}

#[tauri::command]
fn fx_take_pending(state: State<AppState>) -> Vec<serde_json::Value> {
    state
        .pending_fx
        .lock()
        .map(|mut q| std::mem::take(&mut *q))
        .unwrap_or_default()
}

// ---------- 截图 ----------
#[tauri::command]
async fn start_shot(app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    if !state.shot_enabled.load(Ordering::Relaxed) {
        return Ok(false);
    }
    #[cfg(windows)]
    {
        let _g = async_lock(&SHOT_BUILD_LOCK).lock().await;
        state.shot_hide_gen.fetch_add(1, Ordering::SeqCst);
        if let Some(old) = app.get_webview_window("shot") {
            let was_vis = old.is_visible().unwrap_or(false);
            platform::set_shot_hwnd(0);
            let _ = old.hide();
            if was_vis {
                std::thread::sleep(Duration::from_millis(30));
            }
        }
        let Some(shot) = tauri::async_runtime::spawn_blocking(platform::capture_screen)
            .await
            .ok()
            .flatten()
        else {
            return Ok(false);
        };
        let (mon_x, mon_y, mon_w, mon_h) =
            platform::cursor_monitor_rect().unwrap_or((shot.x, shot.y, shot.w, shot.h));
        let seq = state.shot_seq.fetch_add(1, Ordering::SeqCst) + 1;
        if let Ok(mut s) = state.shot.lock() {
            *s = Some(ShotData {
                seq,
                bmp: Arc::new(shot.bmp),
                w: shot.w,
                h: shot.h,
                x: shot.x,
                y: shot.y,
                mon_x,
                mon_y,
                mon_w,
                mon_h,
            });
        }
        let win = if let Some(w) = app.get_webview_window("shot") {
            w
        } else {
            let build_once = || {
                WebviewWindowBuilder::new(&app, "shot", WebviewUrl::App("shot.html".into()))
                    .title("大壮 · 截图")
                    .transparent(false)
                    .decorations(false)
                    .shadow(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .resizable(false)
                    .focused(true)
                    .visible(false)
                    .inner_size(800.0, 600.0)
                    .build()
            };
            let built = match build_once() {
                Ok(w) => Ok(w),
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(80));
                    if let Some(existing) = app.get_webview_window("shot") {
                        Ok(existing)
                    } else {
                        build_once()
                    }
                }
            };
            let Ok(w) = built else {
                if let Ok(mut s) = state.shot.lock() {
                    *s = None;
                }
                return Ok(false);
            };
            w
        };
        let (x, y, w, h) = platform::virtual_screen().unwrap_or((shot.x, shot.y, shot.w, shot.h));
        if let Ok(hwnd) = win.hwnd() {
            platform::set_hwnd_rect(hwnd.0 as isize, x, y, w, h, true);
        } else {
            let _ = win.set_position(PhysicalPosition::new(x, y));
            let _ = win.set_size(tauri::PhysicalSize::new(w.max(1) as u32, h.max(1) as u32));
        }
        let _ = win.set_always_on_top(true);
        let _ = win.show();
        let _ = win.set_focus();
        if let Ok(hwnd) = win.hwnd() {
            let h = hwnd.0 as isize;
            platform::set_shot_hwnd(h);
            platform::bring_topmost_no_activate(h);
        }
        let _ = app.emit_to("shot", "shot-open", serde_json::json!({}));
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, state);
        Ok(false)
    }
}

#[tauri::command]
fn take_shot_data(window: WebviewWindow, state: State<AppState>) -> Option<serde_json::Value> {
    let monitors: Vec<serde_json::Value> = collect_monitors_cached(&window, Some(&state))
        .into_iter()
        .map(|m| serde_json::json!({ "x": m.x, "y": m.y, "w": m.w, "h": m.h }))
        .collect();
    state.shot.lock().ok().and_then(|s| {
        s.as_ref().map(|d| {
            serde_json::json!({
                "seq": d.seq, "w": d.w, "h": d.h, "x": d.x, "y": d.y,
                "monX": d.mon_x, "monY": d.mon_y, "monW": d.mon_w, "monH": d.mon_h,
                "monitors": monitors
            })
        })
    })
}

#[tauri::command]
fn release_shot_raw(state: State<AppState>) {
    if let Ok(mut s) = state.shot.lock() {
        if let Some(ref mut d) = *s {
            d.bmp = Arc::new(Vec::new());
        }
    }
}

#[tauri::command]
fn close_shot(app: AppHandle, state: State<AppState>) {
    if let Ok(mut s) = state.shot.lock() {
        *s = None;
    }
    platform::set_shot_hwnd(0);
    if let Some(win) = app.get_webview_window("shot") {
        let gen = state.shot_hide_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = win.hide();
        let h = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            tauri::async_runtime::block_on(async move {
                let _g = async_lock(&SHOT_BUILD_LOCK).lock().await;
                if h.state::<AppState>().shot_hide_gen.load(Ordering::SeqCst) != gen {
                    return;
                }
                if let Some(w) = h.get_webview_window("shot") {
                    if !w.is_visible().unwrap_or(false) {
                        platform::set_shot_hwnd(0);
                        let _ = w.destroy();
                    }
                }
            });
        });
    }
}

fn serve_shot_protocol(
    state: &AppState,
    req: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let cors_origin = characters::allowed_cors_origin(&req);
    let with_cors = |mut b: tauri::http::response::Builder| {
        b = b
            .header("Access-Control-Allow-Methods", "GET, OPTIONS")
            .header("Access-Control-Allow-Headers", "Content-Type")
            .header("Vary", "Origin");
        if let Some(origin) = cors_origin {
            b = b.header("Access-Control-Allow-Origin", origin);
        }
        b
    };
    if req.method() == tauri::http::Method::OPTIONS {
        return with_cors(tauri::http::Response::builder().status(204))
            .body(Vec::new())
            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
    }
    let bmp_arc = state
        .shot
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| Arc::clone(&s.bmp)))
        .filter(|b| !b.is_empty());
    match bmp_arc {
        Some(arc) => with_cors(
            tauri::http::Response::builder()
                .status(200)
                .header("Content-Type", "image/bmp")
                .header("Cache-Control", "no-store"),
        )
        .body((*arc).clone())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
        None => with_cors(
            tauri::http::Response::builder()
                .status(404)
                .header("Content-Type", "text/plain; charset=utf-8"),
        )
        .body(b"no shot".to_vec())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new())),
    }
}

// ---------- 圆环快捷菜单 ----------
fn validate_open_target(raw: &str) -> Result<(), String> {
    if raw.is_empty() {
        return Err("路径为空".to_string());
    }
    if raw.chars().any(|c| c == '\0' || c == '\r' || c == '\n') {
        return Err("路径包含非法字符".to_string());
    }
    let lower = raw.to_ascii_lowercase();
    let is_windows_drive = raw.len() >= 3
        && raw.as_bytes()[0].is_ascii_alphabetic()
        && raw.as_bytes()[1] == b':'
        && matches!(raw.as_bytes()[2], b'\\' | b'/');
    if !is_windows_drive {
        if let Some(colon) = raw.find(':') {
            let scheme = &lower[..colon];
            let valid_scheme_chars = !scheme.is_empty()
                && scheme.as_bytes()[0].is_ascii_alphabetic()
                && scheme
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'));
            if valid_scheme_chars {
                if !matches!(scheme, "http" | "https") {
                    return Err("仅支持打开 http/https 网址或本地文件".to_string());
                }
                let rest = if scheme == "http" {
                    &raw[4..]
                } else {
                    &raw[5..]
                };
                let after_slashes = rest
                    .strip_prefix("://")
                    .ok_or_else(|| "网址格式无效".to_string())?;
                let host = after_slashes
                    .split(['/', '?', '#'])
                    .next()
                    .unwrap_or("")
                    .trim();
                if host.is_empty() {
                    return Err("网址缺少有效域名".to_string());
                }
                return Ok(());
            }
        }
    }
    // 本地路径：拒绝 UNC 网络共享路径，避免触发 SMB 凭据泄露
    if raw.starts_with(r"\\") || raw.starts_with("//") {
        return Err("不支持直接打开网络共享路径".to_string());
    }
    if !Path::new(raw).exists() {
        return Err("目标文件或文件夹不存在".to_string());
    }
    Ok(())
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let p = path.trim();
    validate_open_target(p)?;
    #[cfg(windows)]
    {
        // 先走 ShellExecute：网址、文件、文件夹都交给系统关联程序，
        // 路径里带 & ^ % " 也不会被命令解释器拆坏
        // ShellExecute 失败直接报错：旧的 cmd /C start 回退会把带引号路径拆坏，
        // 与「不经命令解释器」的设计目标矛盾
        return platform::shell_open(p);
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(p)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = p;
        Err("当前平台不支持".to_string())
    }
}

#[tauri::command]
async fn pick_path(app: AppHandle, kind: String) -> Result<Option<String>, String> {
    let app_c = app.clone();
    let kind_c = kind.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app_c.dialog().file().set_title(match kind_c.as_str() {
            "dir" => "选择文件夹",
            _ => "选择文件",
        });
        if let Some(panel) = app_c.get_webview_window("panel") {
            builder = builder.set_parent(&panel);
        }
        if kind_c == "dir" {
            builder.blocking_pick_folder()
        } else {
            builder.blocking_pick_file()
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Some(panel) = app.get_webview_window("panel") {
        let _ = panel.set_focus();
    }
    let Some(fp) = picked else {
        return Ok(None);
    };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

// ---------- 截图保存与剪贴板 ----------
#[tauri::command]
async fn save_shot_file(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let _ = &state;
    let tauri::ipc::InvokeBody::Raw(bytes_ref) = request.body() else {
        return Err("截图数据格式错误".to_string());
    };
    if bytes_ref.is_empty() {
        return Err("截图数据为空".to_string());
    }
    let bytes = bytes_ref.clone();
    // 图片目录：优先系统 Shell Known Folder，其次 OneDrive 重定向与用户 Pictures
    let pictures = platform::known_folder_path("pictures").or_else(|| {
        for var in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
            if let Ok(root) = std::env::var(var) {
                let cand = PathBuf::from(root).join("Pictures");
                if cand.is_dir() {
                    return Some(cand);
                }
            }
        }
        None
    });
    let base = pictures
        .or_else(|| {
            std::env::var("USERPROFILE")
                .ok()
                .map(|u| PathBuf::from(u).join("Pictures"))
        })
        .or_else(|| {
            std::env::var("HOME")
                .ok()
                .map(|u| PathBuf::from(u).join("Pictures"))
        })
        .unwrap_or_else(std::env::temp_dir)
        .join("大壮截图");
    let _ = std::fs::create_dir_all(&base);
    // 本地时区时间戳（不再硬编码 UTC+8）；取不到才退回 UTC
    let stamp = platform::local_timestamp().unwrap_or_else(|| {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("utc{}", secs)
    });
    let default_name = format!("大壮截图_{}.png", stamp);
    let shot_win = app.get_webview_window("shot");
    if let Some(ref w) = shot_win {
        // 对话框打开期间暂时取消截图全屏窗置顶，防止 Z-order 守护把截图窗拉到保存对话框之上
        platform::set_shot_hwnd(0);
        let _ = w.set_always_on_top(false);
    }
    let app_c = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app_c
            .dialog()
            .file()
            .set_title("选择截图保存位置")
            .set_file_name(&default_name)
            .set_directory(&base)
            .add_filter("PNG 图片", &["png"]);
        if let Some(w) = app_c.get_webview_window("shot") {
            builder = builder.set_parent(&w);
        }
        builder.blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Some(ref w) = app.get_webview_window("shot") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.set_always_on_top(true);
            #[cfg(windows)]
            if let Ok(hwnd) = w.hwnd() {
                let h = hwnd.0 as isize;
                platform::set_shot_hwnd(h);
                platform::bring_topmost_no_activate(h);
            }
            let _ = w.set_focus();
        }
    }
    let Some(fp) = picked else {
        return Ok(None);
    };
    let mut path = fp.into_path().map_err(|e| e.to_string())?;
    if path.extension().is_none() {
        path.set_extension("png");
    }
    let path_ret = path.to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(path_ret))
}

#[tauri::command]
fn copy_image(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(rgba) = request.body() else {
        return Err("图片数据格式错误".to_string());
    };
    let w: u32 = request
        .headers()
        .get("x-w")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    let h: u32 = request
        .headers()
        .get("x-h")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    let expect = (w as usize)
        .checked_mul(h as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| "图片尺寸溢出".to_string())?;
    if w == 0 || h == 0 || rgba.len() != expect {
        return Err(format!(
            "图片数据长度不符: {}x{} 应为 {} 字节，实际 {}",
            w,
            h,
            expect,
            rgba.len()
        ));
    }
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let img = arboard::ImageData {
        width: w as usize,
        height: h as usize,
        bytes: rgba.as_slice().into(),
    };
    cb.set_image(img).map_err(|e| e.to_string())
}

// ---------- 桌面右键菜单「召唤大壮」 ----------

#[tauri::command]
fn set_summon_menu(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();
        return platform::set_summon_menu(&exe, on);
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("当前平台暂不支持".to_string())
    }
}

#[tauri::command]
fn set_taskbar_guard(on: bool) {
    #[cfg(windows)]
    platform::set_taskbar_guard(on);
    #[cfg(not(windows))]
    let _ = on;
}

// ---------- 多只大壮 ----------
#[tauri::command]
fn inst_report(
    state: State<AppState>,
    window: WebviewWindow,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    vx: f64,
    vy: f64,
) {
    if let Ok(mut m) = state.inst.lock() {
        m.insert(
            window.label().to_string(),
            InstRect { x, y, w, h, vx, vy, at: epoch_ms() },
        );
    }
}

#[tauri::command]
fn inst_peers(state: State<AppState>, window: WebviewWindow) -> Vec<serde_json::Value> {
    let me = window.label().to_string();
    let now = epoch_ms();
    let mut out = Vec::new();
    if let Ok(m) = state.inst.lock() {
        for (label, r) in m.iter() {
            if *label == me || now.saturating_sub(r.at) > 1200 {
                continue;
            }
            out.push(serde_json::json!({
                "label": label, "x": r.x, "y": r.y, "w": r.w, "h": r.h,
                "vx": r.vx, "vy": r.vy
            }));
        }
    }
    out
}

// 注意：必须是 async 命令。同步命令在 Tauri 里跑在主线程上，而
// WebviewWindowBuilder::build() 内部要把「建窗口」这件事派回主线程并阻塞等待结果，
// 主线程自己等自己 → 当场死锁：新窗口的页面永远不加载，主线程卡死后设置面板关不掉、
// 换肤/缩放/唤回全部失灵（表现为「多个大壮点了没反应，软件假死」）。
// 声明成 async 后命令跑在运行时线程上，build() 才能正常等主线程建完。
static INST_LOCK: OnceLock<tauri::async_runtime::Mutex<()>> = OnceLock::new();

#[tauri::command]
async fn set_instances(app: AppHandle, n: u32) -> Result<u32, String> {
    // 串行化：并发调用（面板连点/启动恢复撞车）不重复建同 label 窗口
    let _guard = async_lock(&INST_LOCK).lock().await;
    let want = n.min(5);
    let cfg_path = app.state::<AppState>().cfg_path().clone();
    for k in 2..=(want + 1) {
        let label = format!("pet{}", k);
        if app.get_webview_window(&label).is_some() {
            continue;
        }
        let url = format!("pet.html?inst={}", k);
        let build_once = || {
            WebviewWindowBuilder::new(&app, label.clone(), WebviewUrl::App(url.clone().into()))
                .title("大壮")
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .focusable(false)
                .visible(false)
                .inner_size(220.0, 460.0)
                .build()
        };
        let built = match build_once() {
            Ok(w) => Ok(w),
            Err(_) => {
                std::thread::sleep(Duration::from_millis(80));
                if let Some(existing) = app.get_webview_window(&label) {
                    Ok(existing)
                } else {
                    build_once()
                }
            }
        };
        let win = match built {
            Ok(w) => w,
            Err(e) => {
                // 单个窗口建失败不要连累后面的，记一行日志继续；最终返回实际数量
                log_line(&cfg_path, &format!("inst {} build failed: {}", label, e));
                continue;
            }
        };
        let _ = win.set_ignore_cursor_events(true);
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            platform::register_pet_hwnd(hwnd.0 as isize);
        }
        log_line(&cfg_path, &format!("inst {} created", label));
    }
    // 多余的窗口关掉，并清理其命中/拖拽/碰撞/期望矩形状态
    for k in (want + 2)..=6 {
        let label = format!("pet{}", k);
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.destroy();
            log_line(&cfg_path, &format!("inst {} destroyed", label));
        }
        let state = app.state::<AppState>();
        if let Ok(mut m) = state.hit.lock() {
            m.remove(&label);
        }
        if let Ok(mut m) = state.dragging.lock() {
            m.remove(&label);
        }
        if let Ok(mut m) = state.inst.lock() {
            m.remove(&label);
        }
        if let Ok(mut m) = state.desired_rects.lock() {
            m.remove(&label);
        };
    }
    // 返回实际存在的额外窗口数，建失败时面板能看到真实结果
    // destroy 是异步的，只数目标范围内的窗口，避免把待销毁的也算进去
    let actual = (2..=(want + 1))
        .filter(|k| app.get_webview_window(&format!("pet{}", k)).is_some())
        .count() as u32;
    Ok(actual)
}

// ---------- 截图快捷键 ----------
#[tauri::command]
fn register_shot_hotkey(app: AppHandle, state: State<AppState>, accel: String) -> bool {
    register_shortcut_slot(&app, &state.shot_hotkey, &accel, "shot-hotkey")
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    EXITING.store(true, Ordering::SeqCst);
    platform::shutdown_hooks();
    app.exit(0);
}

// 往 exe 同目录的 dazhuang.log 追加一行（前端 debug_log 和 Rust 侧诊断共用）
fn log_line(config_path: &std::path::Path, msg: &str) {
    use std::io::Write;
    let path = config_path
        .parent()
        .map(|p| p.join("dazhuang.log"))
        .unwrap_or_else(|| std::env::temp_dir().join("dazhuang.log"));
    let truncate = std::fs::metadata(&path)
        .map(|m| m.len() > 512 * 1024)
        .unwrap_or(false);
    let mut opt = std::fs::OpenOptions::new();
    opt.create(true).write(true);
    if truncate {
        opt.truncate(true);
    } else {
        opt.append(true);
    }
    if let Ok(mut f) = opt.open(path) {
        let _ = writeln!(f, "{}", msg);
    }
}

#[tauri::command]
fn debug_log(state: State<AppState>, msg: String) {
    log_line(state.cfg_path(), &msg);
}

fn spawn_poller(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_ignore: HashMap<String, bool> = HashMap::new();
        let mut lbtn_prev = false;
        // 每只桌宠各自记录「按下这一刻是否压在人物本体上」
        let mut press_inside: HashMap<String, bool> = HashMap::new();
        let mut prev_cursor_btn: Option<(f64, f64, bool)> = None;
        let mut prev_dragging: HashMap<String, bool> = HashMap::new();
        let mut prev_rects: HashMap<String, (i32, i32, u32, u32)> = HashMap::new();
        let mut z_tick: u32 = 0;
        let mut sleep_ms: u64 = 33;
        let mut last_any_visible: Option<bool> = None;
        let mut prev_any_inside = false;
        loop {
            std::thread::sleep(Duration::from_millis(sleep_ms));
            let state = app.state::<AppState>();
            let wins: Vec<WebviewWindow> = app
                .webview_windows()
                .into_values()
                .filter(|w| w.label().starts_with("pet"))
                .collect();
            if wins.is_empty() {
                if last_any_visible != Some(false) {
                    last_any_visible = Some(false);
                    platform::set_pet_visible(false);
                }
                last_ignore.clear();
                press_inside.clear();
                prev_cursor_btn = None;
                prev_rects.clear();
                sleep_ms = 200;
                continue;
            }
            let mut visible_wins: Vec<(String, WebviewWindow)> = Vec::with_capacity(wins.len());
            for win in wins {
                let label = win.label().to_string();
                if win.is_visible().unwrap_or(false) {
                    visible_wins.push((label, win));
                } else {
                    last_ignore.remove(&label);
                    press_inside.remove(&label);
                    prev_rects.remove(&label);
                }
            }
            if visible_wins.is_empty() {
                if last_any_visible != Some(false) {
                    last_any_visible = Some(false);
                    platform::set_pet_visible(false);
                }
                prev_cursor_btn = None;
                sleep_ms = 200;
                continue;
            }
            if last_any_visible != Some(true) {
                last_any_visible = Some(true);
                platform::set_pet_visible(true);
            }
            sleep_ms = 33;
            z_tick = z_tick.wrapping_add(1);
            #[cfg(windows)]
            {
                let pin_top = state.pin_topmost.load(Ordering::Relaxed);
                let step = if pin_top { 1 } else { 2 };
                if z_tick % step == 0 {
                    for (_, win) in visible_wins.iter() {
                        if let Ok(pet_hwnd) = win.hwnd() {
                            if pin_top {
                                platform::ensure_pin_topmost(pet_hwnd.0 as isize, None);
                            } else {
                                platform::ensure_above_taskbar(
                                    pet_hwnd.0 as isize,
                                    None,
                                    platform::taskbar_guard(),
                                );
                            }
                        }
                    }
                }
            }
            let Some((cx, cy)) = platform::cursor_desktop() else {
                continue;
            };
            let dragging_map = state
                .dragging
                .lock()
                .ok()
                .map(|m| m.clone())
                .unwrap_or_default();
            #[cfg(windows)]
            let btn_now = platform::lbutton_down() || platform::rbutton_down();
            #[cfg(not(windows))]
            let btn_now = platform::lbutton_down();

            let mut cur_rects: HashMap<String, (i32, i32, u32, u32)> =
                HashMap::with_capacity(visible_wins.len());
            for (label, win) in visible_wins.iter() {
                if let (Ok(p), Ok(s)) = (win.outer_position(), win.outer_size()) {
                    cur_rects.insert(label.clone(), (p.x, p.y, s.width, s.height));
                }
            }
            let hit_dirty = state.hit_dirty.swap(false, Ordering::AcqRel);
            let cursor_unchanged = prev_cursor_btn
                .map(|(px, py, pb)| {
                    (cx - px).abs() < 0.5 && (cy - py).abs() < 0.5 && btn_now == pb
                })
                .unwrap_or(false);
            if !hit_dirty
                && cursor_unchanged
                && dragging_map == prev_dragging
                && cur_rects == prev_rects
            {
                sleep_ms = if prev_any_inside { 10 } else { 33 };
                continue;
            }
            prev_cursor_btn = Some((cx, cy, btn_now));
            prev_dragging = dragging_map.clone();
            prev_rects = cur_rects.clone();

            let pressed_now = btn_now && !lbtn_prev;
            let mut claimed = false;
            let mut any_cursor_inside = false;
            for (label, win) in visible_wins.iter() {
                if dragging_map.get(label).copied().unwrap_or(false) {
                    any_cursor_inside = true;
                    if last_ignore.get(label) != Some(&false) {
                        if win.set_ignore_cursor_events(false).is_ok() {
                            #[cfg(windows)]
                            if let Ok(hwnd) = win.hwnd() {
                                let h = hwnd.0 as isize;
                                let _ = win.run_on_main_thread(move || {
                                    platform::refresh_window_frame(h);
                                });
                            }
                            last_ignore.insert(label.clone(), false);
                        }
                    }
                    continue;
                }
                let Some(&(px, py, pw, ph)) = cur_rects.get(label) else {
                    continue;
                };
                let div = if cfg!(windows) {
                    1.0
                } else {
                    win.scale_factor().unwrap_or(1.0)
                };
                let wx = px as f64 / div;
                let wy = py as f64 / div;
                let ww = pw as f64 / div;
                let wh = ph as f64 / div;
                let lx = cx - wx;
                let ly = cy - wy;
                let inside = lx >= 0.0 && ly >= 0.0 && lx < ww && ly < wh;
                if inside {
                    any_cursor_inside = true;
                }
                let mut opaque = false;
                if inside {
                    if let Ok(hit) = state.hit.lock() {
                        if let Some(h) = hit.get(label) {
                            if h.w > 0 && h.h > 0 && !h.cells.is_empty() {
                                let gx = ((lx / ww.max(1.0)) * h.w as f64)
                                    .floor()
                                    .max(0.0)
                                    .min(h.w as f64 - 1.0) as usize;
                                let gy = ((ly / wh.max(1.0)) * h.h as f64)
                                    .floor()
                                    .max(0.0)
                                    .min(h.h as f64 - 1.0) as usize;
                                opaque = h
                                    .cells
                                    .get(gy * h.w as usize + gx)
                                    .copied()
                                    .unwrap_or(0)
                                    == 1;
                            }
                        }
                    }
                }
                let lbtn = btn_now;
                if pressed_now {
                    let take = opaque && !claimed;
                    if take {
                        claimed = true;
                    }
                    press_inside.insert(label.clone(), take);
                }
                let held_inside = press_inside.get(label).copied().unwrap_or(false);
                // 按住期间只认「按下那一刻是否压在人物上」：拖拽时窗口跟着光标跑，
                // 光标必然会有几帧落在人物轮廓外，若这时按当前像素判穿透，
                // 窗口立刻变成点击穿透，前端收不到 pointermove/pointerup，人就彻底拖不动了
                let ignore = if lbtn { !held_inside } else { !opaque };
                if last_ignore.get(label) != Some(&ignore) {
                    if win.set_ignore_cursor_events(ignore).is_ok() {
                        #[cfg(windows)]
                        if let Ok(hwnd) = win.hwnd() {
                            let h = hwnd.0 as isize;
                            let _ = win.run_on_main_thread(move || {
                                platform::refresh_window_frame(h);
                            });
                        }
                        let _ = app.emit_to(
                            label,
                            "hover",
                            serde_json::json!({ "inside": !ignore, "label": label }),
                        );
                        last_ignore.insert(label.clone(), ignore);
                    }
                }
            }
            prev_any_inside = any_cursor_inside;
            sleep_ms = if any_cursor_inside { 10 } else { 33 };
            lbtn_prev = btn_now;
            if !btn_now {
                press_inside.clear();
            }
        }
    });
}

fn fg_same_monitor(win: &WebviewWindow, info: &platform::ForegroundInfo, pm: &MonitorRect) -> bool {
    if cfg!(windows) {
        (info.mon_bounds.0 - pm.x).abs() <= 2.0
            && (info.mon_bounds.1 - pm.y).abs() <= 2.0
            && (info.mon_bounds.2 - pm.w).abs() <= 2.0
            && (info.mon_bounds.3 - pm.h).abs() <= 2.0
    } else {
        let state = win.app_handle().try_state::<AppState>();
        let mons = collect_monitors_cached(win, state.as_deref());
        let cx = info.rect.0 + info.rect.2 * 0.5;
        let cy = info.rect.1 + info.rect.3 * 0.5;
        monitor_for_point(&mons, cx, cy)
            .map(|m| (m.x - pm.x).abs() <= 2.0 && (m.y - pm.y).abs() <= 2.0)
            .unwrap_or(true)
    }
}

fn fg_work_rect(
    win: &WebviewWindow,
    info: &platform::ForegroundInfo,
    pet_mr: Option<&MonitorRect>,
) -> WorkRect {
    if cfg!(windows) {
        return WorkRect {
            x: info.mon_work.0,
            y: info.mon_work.1,
            w: info.mon_work.2,
            h: info.mon_work.3,
        };
    }
    let state = win.app_handle().try_state::<AppState>();
    let mons = collect_monitors_cached(win, state.as_deref());
    let cx = info.rect.0 + info.rect.2 * 0.5;
    let cy = info.rect.1 + info.rect.3 * 0.5;
    if let Some(m) = monitor_for_point(&mons, cx, cy) {
        WorkRect {
            x: m.work_x,
            y: m.work_y,
            w: m.work_w,
            h: m.work_h,
        }
    } else if let Some(pm) = pet_mr {
        WorkRect {
            x: pm.work_x,
            y: pm.work_y,
            w: pm.work_w,
            h: pm.work_h,
        }
    } else {
        WorkRect {
            x: 0.0,
            y: 0.0,
            w: 1600.0,
            h: 900.0,
        }
    }
}

fn spawn_follow(app: AppHandle) {
    std::thread::spawn(move || {
        #[derive(PartialEq, Eq)]
        struct SeatKey {
            x: i64,
            y: i64,
            w: i64,
            h: i64,
            wx: i64,
            wy: i64,
            ww: i64,
            wh: i64,
            taskbar: bool,
            id: i64,
            gone: bool,
        }
        let mut last: Option<SeatKey> = None;
        let mut fullscreen = false;
        let mut prev_fg_id: i64 = 0;
        loop {
            let follow = app.state::<AppState>().follow_on.load(Ordering::Relaxed);
            let sleep_ms = if cfg!(windows) {
                if follow { 150 } else { 400 }
            } else if follow {
                500
            } else {
                1500
            };
            std::thread::sleep(Duration::from_millis(sleep_ms));
            let Some(win) = app.get_webview_window("pet") else {
                continue;
            };
            let primary = win.primary_monitor().ok().flatten();
            let pet_mon = win
                .current_monitor()
                .ok()
                .flatten()
                .or_else(|| primary.clone());
            let pet_mr = pet_mon
                .as_ref()
                .map(|m| monitor_to_rect(m, primary.as_ref()));

            let fg = platform::foreground_info();
            let same_mon = match (&fg, &pet_mr) {
                (Some(info), Some(pm)) => fg_same_monitor(&win, info, pm),
                _ => true,
            };

            // 全屏判定必须包含已自动隐藏的桌宠窗口：若只看可见窗口，
            // pin off 时隐藏后 pet_wins 为空 -> 误判退出全屏 -> 显示 ->
            // 再次判定全屏 -> 隐藏，形成规律闪烁（TG 全屏看图复现）。
            let pet_wins: Vec<WebviewWindow> = app
                .webview_windows()
                .into_iter()
                .filter(|(lbl, _)| lbl.starts_with("pet"))
                .map(|(_, w)| w)
                .collect();
            let is_fs = match &fg {
                Some(info) => pet_wins.iter().any(|pw| {
                    let pm_opt = pw
                        .current_monitor()
                        .ok()
                        .flatten()
                        .or_else(|| primary.clone())
                        .map(|m| monitor_to_rect(&m, primary.as_ref()));
                    let Some(pm) = pm_opt else { return false };
                    if !fg_same_monitor(pw, info, &pm) {
                        return false;
                    }
                    if cfg!(windows) {
                        info.is_fullscreen
                    } else {
                        let r = info.rect;
                        (r.2 - pm.w).abs() <= 2.0
                            && (r.3 - pm.h).abs() <= 2.0
                            && (r.0 - pm.x).abs() <= 2.0
                            && (r.1 - pm.y).abs() <= 2.0
                    }
                }),
                None => false,
            };

            if is_fs != fullscreen {
                fullscreen = is_fs;
                let fs_payload = serde_json::json!({ "on": fullscreen });
                for (label, w) in app.webview_windows() {
                    if label.starts_with("pet") {
                        let _ = w.emit("fullscreen", fs_payload.clone());
                    }
                }
                #[cfg(windows)]
                if fullscreen && app.state::<AppState>().pin_topmost.load(Ordering::Relaxed) {
                    for (label, w) in app.webview_windows() {
                        if label.starts_with("pet") {
                            if let Ok(hwnd) = w.hwnd() {
                                platform::force_pin_topmost(hwnd.0 as isize);
                            }
                        }
                    }
                    // 全屏应用刚启动时 DWM 会延迟切入独立全屏层，在 180ms / 550ms 后补拉两轮
                    let h = app.clone();
                    std::thread::spawn(move || {
                        for delay in [180u64, 370u64] {
                            std::thread::sleep(Duration::from_millis(delay));
                            if !h.state::<AppState>().pin_topmost.load(Ordering::Relaxed) {
                                break;
                            }
                            for (label, w) in h.webview_windows() {
                                if label.starts_with("pet") {
                                    if let Ok(hwnd) = w.hwnd() {
                                        platform::force_pin_topmost(hwnd.0 as isize);
                                    }
                                }
                            }
                        }
                    });
                }
            }
            if is_fs {
                last = None;
                prev_fg_id = 0;
                continue;
            }
            if !follow && last.is_some() {
                prev_fg_id = 0;
                continue;
            }
            if fg.is_some() && !same_mon && fg.as_ref().map(|i| i.is_fullscreen).unwrap_or(false) {
                // 另一块显示器上开着全屏应用时不跟过去，避免桌宠压到全屏游戏/视频上
                last = None;
                continue;
            }

            let fg_id = fg.as_ref().map(|i| i.id).unwrap_or(0);
            // 吸附目标窗口关闭/最小化：发 gone 任务栏落座，前端重力掉落且不跳新前台窗口
            let gone = pet_mr.is_some() && prev_fg_id != 0 && fg_id != prev_fg_id && platform::window_gone(prev_fg_id);
            // 无条件更新：旧实现 fg 为桌面(0) 时不更新，prev 指向已关闭窗口，
            // 之后用户切到任何新窗口都会再误报一次 gone，把新窗口误判为
            // 「掉落后不自动跳过去」的目标，吸附跟随就此卡死
            prev_fg_id = fg_id;
            let (rect, work, is_taskbar) = if let (true, Some(pm)) = (gone, pet_mr.as_ref()) {
                let work = WorkRect { x: pm.work_x, y: pm.work_y, w: pm.work_w, h: pm.work_h };
                ((pm.work_x, pm.work_y + pm.work_h, pm.work_w, 2.0), work, true)
            } else if let Some(info) = fg {
                (info.rect, fg_work_rect(&win, &info, pet_mr.as_ref()), false)
            } else if let Some(ref pm) = pet_mr {
                let work = WorkRect {
                    x: pm.work_x,
                    y: pm.work_y,
                    w: pm.work_w,
                    h: pm.work_h,
                };
                ((pm.work_x, pm.work_y + pm.work_h, pm.work_w, 2.0), work, true)
            } else {
                last = None;
                continue;
            };

            let key = SeatKey {
                id: if is_taskbar { 0 } else { fg_id },
                gone,
                x: rect.0.round() as i64,
                y: rect.1.round() as i64,
                w: rect.2.round() as i64,
                h: rect.3.round() as i64,
                wx: work.x.round() as i64,
                wy: work.y.round() as i64,
                ww: work.w.round() as i64,
                wh: work.h.round() as i64,
                taskbar: is_taskbar,
            };
            if last.as_ref() != Some(&key) {
                let payload = serde_json::json!({
                    "x": key.x, "y": key.y, "w": key.w, "h": key.h,
                    "is_taskbar": key.taskbar, "id": key.id, "gone": key.gone, "next_id": fg_id,
                    "work": { "x": key.wx, "y": key.wy, "w": key.ww, "h": key.wh }
                });
                last = Some(key);
                let _ = app.emit_to("pet", "seat", payload);
            }
        }
    });
}

#[cfg(windows)]
fn spawn_clipboard(app: AppHandle) {
    platform::start_clipboard_listener(app);
}

#[cfg(not(windows))]
fn spawn_clipboard(app: AppHandle) {
    std::thread::spawn(move || {
        let mut cb = arboard::Clipboard::new().ok();
        let mut last = String::new();
        let mut was_on = false;
        loop {
            std::thread::sleep(Duration::from_millis(900));
            let on = app.state::<AppState>().clip_on.load(Ordering::Relaxed);
            if !on {
                // 开关关着：不读剪贴板
                was_on = false;
                continue;
            }
            if cb.is_none() {
                cb = arboard::Clipboard::new().ok();
            }
            if let Some(ref mut c) = cb {
                if let Ok(text) = c.get_text() {
                    let text = text.trim().to_string();
                    if !was_on {
                        // 刚打开：当前内容只做基线，不当新复制上报
                        last = text;
                        was_on = true;
                        continue;
                    }
                    if !text.is_empty() && text != last && text.chars().count() <= 500 {
                        last = text.clone();
                        if let Some(pet) = app.get_webview_window("pet") {
                            let _ = pet.emit("clip", serde_json::json!({ "text": text }));
                        }
                    }
                }
            }
        }
    });
}

fn spawn_volume(app: AppHandle) {
    std::thread::spawn(move || {
        let interval = if cfg!(windows) { 500 } else { 1500 };
        let mut last = -1.0f64;
        loop {
            std::thread::sleep(Duration::from_millis(interval));
            // 桌宠隐藏时不轮询音量（OSD 本来也不会显示），省掉无谓 COM 调用
            let pet_visible = app
                .get_webview_window("pet")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);
            if !pet_visible {
                continue;
            }
            if let Some(pct) = platform::volume_pct() {
                if (pct - last).abs() >= 1.0 {
                    last = pct;
                    let _ = app.emit_to("pet", "volume", serde_json::json!({ "pct": pct }));
                }
            }
        }
    });
}

#[cfg(windows)]
fn spawn_audio(app: AppHandle) {
    std::thread::spawn(move || {
        // 有声音时 300ms 实时追踪；连续静音时节流为 1.5s 发一次心跳（远小于前端 AUDIO_LOST = 2.5s），
        // 桌宠隐藏或关掉听歌开关时不采 COM 音频接口
        let mut fails = 0u32;
        let mut silent_ticks = 5u32;
        let mut was_loud = false;
        loop {
            std::thread::sleep(Duration::from_millis(300));
            let pet_visible = app
                .get_webview_window("pet")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);
            if !pet_visible || !app.state::<AppState>().music_on.load(Ordering::Relaxed) {
                fails = 0;
                silent_ticks = 5;
                was_loud = false;
                continue;
            }
            let peak = platform::audio_peak();
            if peak.is_none() {
                fails += 1;
                if fails % 3 == 0 {
                    platform::audio_reset();
                }
            } else {
                fails = 0;
            }
            let val = peak.unwrap_or(0.0);
            if val > 0.0005 {
                was_loud = true;
                silent_ticks = 0;
                let _ = app.emit_to("pet", "audio", serde_json::json!({ "peak": val }));
            } else {
                silent_ticks += 1;
                if was_loud || silent_ticks >= 5 {
                    was_loud = false;
                    silent_ticks = 0;
                    let _ = app.emit_to("pet", "audio", serde_json::json!({ "peak": 0.0 }));
                }
            }
        }
    });
}

#[cfg(not(windows))]
fn spawn_audio(_app: AppHandle) {}

/// 轮询桌面新出现的文件夹 → folder-new 事件（peek_folder 开着才扫）
fn spawn_folder_watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Some(d) = platform::known_folder_path("desktop") {
            let canon = d.canonicalize().unwrap_or_else(|_| d.clone());
            if d.is_dir() && !dirs.contains(&canon) {
                dirs.push(canon);
            }
        }
        // OneDrive 重定向桌面优先，其次个人/公用桌面；去重
        for var in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial", "USERPROFILE", "PUBLIC"] {
            if let Ok(root) = std::env::var(var) {
                let d = PathBuf::from(root).join("Desktop");
                // 按规范化路径去重（重定向桌面与个人桌面可能是同一目录）
                let canon = d.canonicalize().unwrap_or_else(|_| d.clone());
                if d.is_dir() && !dirs.contains(&canon) {
                    dirs.push(canon);
                }
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            let d = PathBuf::from(home).join("Desktop");
            if d.is_dir() && !dirs.contains(&d) {
                dirs.push(d);
            }
        }
        let mut known: HashMap<PathBuf, std::collections::HashSet<String>> = HashMap::new();
        let mut seeded = false;
        loop {
            std::thread::sleep(Duration::from_millis(1200));
            if !app.state::<AppState>().peek_folder.load(Ordering::Relaxed) {
                // 开关关着：不扫桌面；重新打开时重新播种，已有文件夹不误报新建
                seeded = false;
                known.clear();
                continue;
            }
            for d in dirs.iter() {
                let mut cur: std::collections::HashSet<String> = Default::default();
                if let Ok(rd) = std::fs::read_dir(d) {
                    for e in rd.flatten() {
                        if e.path().is_dir() {
                            cur.insert(e.file_name().to_string_lossy().to_string());
                        }
                    }
                }
                let prev = known.entry(d.clone()).or_default();
                if seeded {
                    for name in cur.iter() {
                        if !prev.contains(name) {
                            // 改名/移动进桌面的旧文件夹创建时间很旧，不算新建；
                            // 取不到创建时间时保守上报
                            let fresh = std::fs::metadata(d.join(name))
                                .and_then(|m| m.created())
                                .map(|t| {
                                    t.elapsed()
                                        .map(|e| e < Duration::from_secs(20))
                                        .unwrap_or(true)
                                })
                                .unwrap_or(true);
                            if fresh {
                                if let Some(pet) = app.get_webview_window("pet") {
                                    let _ = pet.emit(
                                        "folder-new",
                                        serde_json::json!({
                                            "dir": d.to_string_lossy().to_string(),
                                            "name": name
                                        }),
                                    );
                                }
                            }
                        }
                    }
                }
                *prev = cur;
            }
            seeded = true;
        }
    });
}

pub fn run() {
    // 更新助手副本（自复制改名）只负责等旧进程退出后拉起安装器，
    // 必须在任何初始化之前拦截，否则会多开一个桌宠实例。
    if updater::maybe_run_update_helper() {
        return;
    }
    // 没有 WebView2 运行库的电脑先给中文提示并自动安装，避免弹出 Tauri 的英文报错
    #[cfg(windows)]
    platform::ensure_webview2();
    let startup_summon = summon_arg(&std::env::args().collect::<Vec<_>>());
    tauri::Builder::default()
        .manage(AppState::new())
        .register_asynchronous_uri_scheme_protocol("petchar", |ctx, req, responder| {
            let dir = ctx.app_handle().state::<AppState>().chars_dir().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(characters::serve_protocol(&dir, req));
            });
        })
        .register_uri_scheme_protocol("petshot", |ctx, req| {
            let state = ctx.app_handle().state::<AppState>();
            serve_shot_protocol(&state, req)
        })
        // 单实例兜底：第二实例直接退出并唤起已有实例（配置与目录解析推迟到 setup，
        // 第二实例不碰磁盘即退出）
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(target) = summon_arg(&args) {
                emit_summon(app, &target);
                return;
            }
            #[cfg(windows)]
            let prev = platform::foreground();
            #[cfg(windows)]
            let (pin_top, guard) = (
                app.state::<AppState>().pin_topmost.load(Ordering::Relaxed),
                platform::taskbar_guard(),
            );
            // 第二进程唤起：给所有 pet* 同步 recall 并拉回可见且保持置顶（不抢前台焦点）
            for (label, win) in app.webview_windows() {
                if label.starts_with("pet") {
                    let _ = win.emit("panel-cmd", serde_json::json!({ "cmd": "recall" }));
                    let _ = win.set_always_on_top(true);
                    let _ = win.set_focusable(false);
                    let _ = win.show();
                }
            }
            #[cfg(windows)]
            {
                platform::restore_foreground(prev);
                for (label, win) in app.webview_windows() {
                    if label.starts_with("pet") {
                        if let Ok(hwnd) = win.hwnd() {
                            if pin_top {
                                platform::force_pin_topmost(hwnd.0 as isize);
                            } else {
                                platform::ensure_above_taskbar(hwnd.0 as isize, None, guard);
                            }
                        }
                    }
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![
            get_env,
            load_config,
            save_config,
            set_window_rect,
            get_layout,
            set_hit_mask,
            set_ignore_cursor,
            set_dragging,
            request_seat,
            snap_target,
            show_pet,
            set_pets_hidden,
            cursor_pos,
            sock_prepare,
            sock_start,
            sock_move,
            sock_hide,
            sock_take_pending,
            sock_take_preload,
            open_panel,
            set_panel_title,
            close_panel,
            set_panel_prefill,
            take_panel_prefill,
            register_hotkey,
            get_autostart,
            set_autostart,
            check_update,
            download_update,
            install_update,
            list_characters,
            import_character_folder,
            import_character_zip,
            create_character,
            pick_action_files,
            upsert_character_action,
            delete_character_action,
            save_character_manifest,
            save_character_asset,
            delete_character_asset,
            rename_character,
            delete_character,
            reset_builtin_character,
            open_characters_dir,
            get_export_dir,
            set_export_dir,
            pick_export_dir,
            save_export_file,
            open_calibrator,
            destroy_calibrator,
            fx_show,
            fx_hide,
            fx_send,
            fx_take_pending,
            lbutton_down,
            start_shot,
            take_shot_data,
            release_shot_raw,
            close_shot,
            open_path,
            pick_path,
            save_shot_file,
            copy_image,
            set_summon_menu,
            set_taskbar_guard,
            inst_report,
            inst_peers,
            set_instances,
            register_shot_hotkey,
            quit_app,
            debug_log
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let state = handle.state::<AppState>();
            let path = state.cfg_path().clone();
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
                let _ = std::fs::remove_file(dir.join("summon.cmd"));
            }
            if !path.exists() {
                let _ = std::fs::write(&path, "");
            }
            let _ = std::fs::create_dir_all(state.chars_dir());
            std::thread::spawn(updater::cleanup_stale_temp);
            let text = config::read(&path);
            let accel = config::ini_get(&text, "pet", "hide_key")
                .unwrap_or_else(|| "Ctrl+Alt+H".to_string());
            apply_switches(&state, &text);
            register_hotkey_impl(&handle, Some(&state), &accel);
            if ini_bool(&text, "shot_enabled", false) {
                let shot_accel = config::ini_get(&text, "pet", "shot_key")
                    .unwrap_or_else(|| "Ctrl+Alt+S".to_string());
                let _ = register_shot_hotkey(handle.clone(), state, shot_accel);
            }
            #[cfg(windows)]
            {
                platform::set_taskbar_guard(ini_bool(&text, "taskbar_guard", true));
                if ini_bool(&text, "summon_menu", false) {
                    let _ = set_summon_menu(true);
                }
            }
            // 开机自启只在首次运行（ini 里还没有 autostart 键）按默认开启一次；
            // 之后以系统实际状态为准，不再每次启动把用户在系统设置里的禁用改回去，
            // 也不主动 disable。用户在面板切换时由 set_autostart 写注册表。
            if config::ini_get(&text, "pet", "autostart").is_none() {
                use tauri_plugin_autostart::ManagerExt;
                let manager = handle.autolaunch();
                if !manager.is_enabled().unwrap_or(false) {
                    let _ = manager.enable();
                }
                let actual = if manager.is_enabled().unwrap_or(false) { "1" } else { "0" };
                let updated = config::ini_set(&text, "pet", "autostart", actual);
                let _ = config::write(&path, &updated);
            }
            spawn_poller(handle.clone());
            spawn_follow(handle.clone());
            spawn_clipboard(handle.clone());
            spawn_volume(handle.clone());
            spawn_audio(handle.clone());
            spawn_folder_watch(handle.clone());
            if let Some(target) = startup_summon.clone() {
                // 本进程就是主实例且带 --summon 启动：等前端监听就绪再发
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(2500));
                    emit_summon(&h, &target);
                });
            }
            #[cfg(windows)]
            {
                platform::start_keyboard_hook(handle.clone());
                let pet_hwnd = handle
                    .get_webview_window("pet")
                    .and_then(|w| w.hwnd().ok())
                    .map(|h| h.0 as isize)
                    .unwrap_or(0);
                if pet_hwnd != 0 {
                    platform::start_zorder_guard(pet_hwnd, 0);
                }
            }
            // 系统托盘（桌面版）
            {
                let recall_item = MenuItem::with_id(app, "recall", "叫回大壮", true, None::<&str>)?;
                let open_settings = MenuItem::with_id(app, "open-panel-home", "设置", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
                let separator = PredefinedMenuItem::separator(app)?;
                let menu = Menu::with_items(app, &[&recall_item, &open_settings, &separator, &quit_item])?;
                let mut tray_builder = TrayIconBuilder::with_id("main");
                if let Some(icon) = app.default_window_icon().cloned() {
                    tray_builder = tray_builder.icon(icon);
                }
                let _tray = tray_builder
                    .menu(&menu)
                    .show_menu_on_left_click(true)
                    .tooltip("大壮桌宠")
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "recall" => {
                            // 托盘「叫回大壮」：被别的程序挡住 / 自己跑到屏幕外时一键拉回最前
                            let _ = app.emit("panel-cmd", serde_json::json!({ "cmd": "recall" }));
                        }
                        "open-panel-home" => {
                            let _ = app.emit_to("pet", "tray-open-panel", serde_json::json!({}));
                        }
                        "quit" => {
                            EXITING.store(true, Ordering::SeqCst);
                            let before_gen = app.state::<AppState>().config_gen.load(Ordering::SeqCst);
                            let _ = app.emit("panel-cmd", serde_json::json!({ "cmd": "quit" }));
                            let handle_q = app.clone();
                            std::thread::spawn(move || {
                                // 等前端 persist 落盘（config_gen 递增）再退出，最多等 2 秒
                                for _ in 0..40 {
                                    std::thread::sleep(Duration::from_millis(50));
                                    if handle_q.state::<AppState>().config_gen.load(Ordering::SeqCst) != before_gen {
                                        break;
                                    }
                                }
                                platform::shutdown_hooks();
                                handle_q.exit(0);
                            });
                        }
                        _ => {}
                    })
                    .build(app)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "panel" {
                    // Alt+F4 与失焦/关闭按钮统一走隐藏+恢复 Z 序，不直接销毁
                    api.prevent_close();
                    hide_panel_restore(&window.app_handle());
                } else if window.label() == "fx" {
                    platform::set_fx_hwnd(0);
                    if let Ok(mut pending) = window.app_handle().state::<AppState>().pending_fx.lock() {
                        pending.clear();
                    }
                } else if window.label() == "sock" {
                    platform::set_sock_hwnd(0);
                    let st = window.app_handle().state::<AppState>();
                    st.sock_ready.store(false, Ordering::SeqCst);
                    if let Ok(mut pending) = st.pending_sock.lock() {
                        *pending = None;
                    };
                    if let Ok(mut pre) = st.pending_sock_preload.lock() {
                        *pre = None;
                    };
                } else if window.label() == "shot" {
                    platform::set_shot_hwnd(0);
                    if let Ok(mut s) = window.app_handle().state::<AppState>().shot.lock() {
                        *s = None;
                    }
                } else if window.label() == "calibrator" {
                    api.prevent_close();
                    let st = window.app_handle().state::<AppState>();
                    if st
                        .calibrator_closing
                        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                        .is_ok()
                    {
                        let cgen = st.calibrator_close_gen.fetch_add(1, Ordering::SeqCst) + 1;
                        let _ = window.app_handle().emit_to(
                            "calibrator",
                            "calibrator-close-req",
                            serde_json::json!({ "gen": cgen }),
                        );
                        let h = window.app_handle().clone();
                        std::thread::spawn(move || {
                            // 前端保存完成后主动 destroy；这里只是长超时兜底，
                            // 1.5 秒会中断大素材保存形成不一致角色包
                            std::thread::sleep(Duration::from_secs(20));
                            tauri::async_runtime::block_on(async move {
                                let _g = async_lock(&CALIBRATOR_BUILD_LOCK).lock().await;
                                let st = h.state::<AppState>();
                                if st.calibrator_close_gen.load(Ordering::SeqCst) == cgen
                                    && st.calibrator_closing.swap(false, Ordering::SeqCst)
                                {
                                    if let Some(w) = h.get_webview_window("calibrator") {
                                        let _ = w.destroy();
                                    }
                                }
                            });
                        });
                    }
                } else if window.label().starts_with("pet") && !EXITING.load(Ordering::SeqCst) {
                    // Alt+F4 / 任务栏关闭桌宠时不能真把窗口销毁：主宠窗口一没，
                    // 面板指令、命中掩膜、碰撞上报全断线，进程留在后台再也叫不回来。
                    // 这里改成「隐藏」，前端把 hidden 状态同步上，快捷键一键召回。
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window
                        .app_handle()
                        .emit("pet-hidden", serde_json::json!({ "label": window.label() }));
                }
            }
            if let tauri::WindowEvent::Destroyed = event {
                if window.label() == "calibrator" {
                    let st = window.app_handle().state::<AppState>();
                    st.calibrator_closing.store(false, Ordering::SeqCst);
                } else if window.label() == "sock" {
                    platform::set_sock_hwnd(0);
                    let st = window.app_handle().state::<AppState>();
                    st.sock_ready.store(false, Ordering::SeqCst);
                } else if window.label() == "fx" {
                    platform::set_fx_hwnd(0);
                } else if window.label() == "shot" {
                    platform::set_shot_hwnd(0);
                }
            }
            if let tauri::WindowEvent::Moved(pos) = event {
                if window.label() == "panel" {
                    let st = window.app_handle().state::<AppState>();
                    if let Ok(mut map) = st.desired_rects.lock() {
                        if let Some(entry) = map.get_mut("panel") {
                            entry.0 = pos.x;
                            entry.1 = pos.y;
                        }
                    };
                }
            }
            #[cfg(windows)]
            if let tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } = event {
                let label = window.label().to_string();
                let sf = *scale_factor;
                if let Ok(mut c) = window.app_handle().state::<AppState>().monitor_cache.lock() {
                    *c = None;
                }
                let w_clone = window.clone();
                let _ = window.run_on_main_thread(move || {
                    let app = w_clone.app_handle();
                    if label == "fx" || label == "shot" {
                        if let Some((vx, vy, vw, vh)) = platform::virtual_screen() {
                            #[cfg(windows)]
                            if let Ok(hwnd) = w_clone.hwnd() {
                                platform::set_hwnd_rect(hwnd.0 as isize, vx, vy, vw, vh, true);
                            }
                            #[cfg(not(windows))]
                            {
                                let _ = w_clone.set_position(LogicalPosition::new(vx as f64, vy as f64));
                                let _ = w_clone.set_size(LogicalSize::new(vw.max(1) as f64, vh.max(1) as f64));
                            }
                            let _ = w_clone.emit(
                                "window-sync",
                                serde_json::json!({
                                    "x": vx, "y": vy, "scale": sf, "label": label
                                }),
                            );
                        }
                        return;
                    }
                    let state = app.state::<AppState>();
                    let desired = state
                        .desired_rects
                        .lock()
                        .ok()
                        .and_then(|map| map.get(&label).copied());
                    let (dx, dy) = if label == "panel" {
                        if let Some((_, _, lw, lh)) = desired {
                            let pw = (lw * sf).round().max(1.0) as u32;
                            let ph = (lh * sf).round().max(1.0) as u32;
                            let _ = w_clone.set_size(tauri::PhysicalSize::new(pw, ph));
                        }
                        w_clone
                            .outer_position()
                            .map(|pos| (pos.x, pos.y))
                            .unwrap_or((0, 0))
                    } else {
                        match desired {
                            Some((dx, dy, lw, lh)) => {
                                #[cfg(windows)]
                                {
                                    let pw = (lw * sf).round().max(1.0) as i32;
                                    let ph = (lh * sf).round().max(1.0) as i32;
                                    if let Ok(hwnd) = w_clone.hwnd() {
                                        platform::set_hwnd_rect(hwnd.0 as isize, dx, dy, pw, ph, true);
                                    }
                                }
                                #[cfg(not(windows))]
                                {
                                    let _ = w_clone.set_size(LogicalSize::new(lw, lh));
                                    let _ = w_clone.set_position(PhysicalPosition::new(dx, dy));
                                }
                                (dx, dy)
                            }
                            None => w_clone
                                .outer_position()
                                .map(|pos| (pos.x, pos.y))
                                .unwrap_or((0, 0)),
                        }
                    };
                    // 定向发给发生 DPI 变化的窗口本身（pet2-pet6 也要更新 coordScale，
                    // 旧实现只通知主宠，额外大壮拖拽抓点/hitMask 偏移）
                    let _ = w_clone.emit(
                        "window-sync",
                        serde_json::json!({
                            "x": dx, "y": dy, "scale": sf, "label": label
                        }),
                    );
                });
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
