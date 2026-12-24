// Windows：全局光标、DWM 前台窗口矩形、非阻塞键盘钩子、事件驱动剪贴板、系统音量与扬声器峰值
use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, OnceLock};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Copy, Debug)]
pub struct ForegroundInfo {
    pub rect: (f64, f64, f64, f64),
    pub mon_bounds: (f64, f64, f64, f64),
    pub mon_work: (f64, f64, f64, f64),
    pub is_fullscreen: bool,
    pub id: i64,
}

#[repr(C)]
#[derive(Default, Clone, Copy, PartialEq, Eq)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
struct MonitorInfo {
    cb_size: u32,
    rc_monitor: Rect,
    rc_work: Rect,
    dw_flags: u32,
}

#[repr(C)]
struct KeyHook {
    vk_code: u32,
    scan_code: u32,
    flags: u32,
    time: u32,
    extra: usize,
}

#[repr(C)]
#[derive(Default)]
struct Msg {
    hwnd: isize,
    message: u32,
    wparam: usize,
    lparam: isize,
    time: u32,
    pt: Point,
}

#[repr(C)]
struct WndClassW {
    style: u32,
    lpfn_wnd_proc: WndProc,
    cb_cls_extra: i32,
    cb_wnd_extra: i32,
    h_instance: isize,
    h_icon: isize,
    h_cursor: isize,
    hbr_background: isize,
    lpsz_menu_name: *const u16,
    lpsz_class_name: *const u16,
}

type HookProc = unsafe extern "system" fn(i32, usize, isize) -> isize;
type WndProc = unsafe extern "system" fn(isize, u32, usize, isize) -> isize;
type WinEventProc = unsafe extern "system" fn(isize, u32, isize, i32, i32, u32, u32);

#[link(name = "user32")]
extern "system" {
    fn GetForegroundWindow() -> isize;
    fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, flags: u32) -> i32;
    fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
    fn IsWindowVisible(hwnd: isize) -> i32;
    fn IsWindow(hwnd: isize) -> i32;
    fn ShowWindow(hwnd: isize, cmd_show: i32) -> i32;
    fn IsIconic(hwnd: isize) -> i32;
    fn GetClassNameW(hwnd: isize, buf: *mut u16, max: i32) -> i32;
    fn GetCursorPos(p: *mut Point) -> i32;
    fn GetAsyncKeyState(vk: i32) -> i16;
    fn GetKeyState(vk: i32) -> i16;
    fn ToUnicodeEx(
        vk: u32,
        scan: u32,
        state: *const u8,
        buf: *mut u16,
        n: i32,
        flags: u32,
        layout: isize,
    ) -> i32;
    fn GetKeyboardLayout(thread: u32) -> isize;
    fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    fn MapVirtualKeyW(code: u32, map_type: u32) -> u32;
    fn AttachThreadInput(id_attach: u32, id_attach_to: u32, attach: i32) -> i32;
    fn SetWindowsHookExW(id: i32, proc_: HookProc, hmod: isize, thread: u32) -> isize;
    fn UnhookWindowsHookEx(hhk: isize) -> i32;
    fn CallNextHookEx(hook: isize, code: i32, wp: usize, lp: isize) -> isize;
    fn GetMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
    fn PeekMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32, remove: u32) -> i32;
    fn PostQuitMessage(exit_code: i32);
    fn TranslateMessage(msg: *const Msg) -> i32;
    fn DispatchMessageW(msg: *const Msg) -> isize;
    fn PostMessageW(hwnd: isize, msg: u32, wp: usize, lp: isize) -> i32;
    fn PostThreadMessageW(id_thread: u32, msg: u32, wp: usize, lp: isize) -> i32;
    fn SetForegroundWindow(hwnd: isize) -> i32;
    fn IsHungAppWindow(hwnd: isize) -> i32;
    fn MonitorFromWindow(hwnd: isize, flags: u32) -> isize;
    fn MonitorFromPoint(pt: Point, flags: u32) -> isize;
    fn GetMonitorInfoW(hmon: isize, info: *mut MonitorInfo) -> i32;
    fn SetWindowPos(
        hwnd: isize,
        insert_after: isize,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> i32;
    fn GetWindowLongW(hwnd: isize, index: i32) -> i32;
    fn SetWindowLongW(hwnd: isize, index: i32, new_long: i32) -> i32;
    fn GetWindow(hwnd: isize, cmd: u32) -> isize;
    fn EnumWindows(cb: unsafe extern "system" fn(isize, isize) -> i32, param: isize) -> i32;
    fn RegisterClassW(wc: *const WndClassW) -> u16;
    fn CreateWindowExW(
        ex_style: u32,
        class_name: *const u16,
        window_name: *const u16,
        style: u32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        parent: isize,
        menu: isize,
        instance: isize,
        param: *const std::ffi::c_void,
    ) -> isize;
    fn DestroyWindow(hwnd: isize) -> i32;
    fn DefWindowProcW(hwnd: isize, msg: u32, wp: usize, lp: isize) -> isize;
    fn AddClipboardFormatListener(hwnd: isize) -> i32;
    fn RemoveClipboardFormatListener(hwnd: isize) -> i32;
    fn IsClipboardFormatAvailable(format: u32) -> i32;
    fn RegisterClipboardFormatW(name: *const u16) -> u32;
    fn GetDC(hwnd: isize) -> isize;
    fn ReleaseDC(hwnd: isize, hdc: isize) -> i32;
    fn GetSystemMetrics(index: i32) -> i32;
    fn SetWinEventHook(
        event_min: u32,
        event_max: u32,
        hmod_win_event_proc: isize,
        pfn_win_event_proc: WinEventProc,
        id_process: u32,
        id_thread: u32,
        dw_flags: u32,
    ) -> isize;
    fn UnhookWinEvent(hook: isize) -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmGetWindowAttribute(
        hwnd: isize,
        attr: u32,
        pv: *mut std::ffi::c_void,
        cb: u32,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(name: *const u16) -> isize;
    fn GetCurrentProcessId() -> u32;
    fn GetCurrentThreadId() -> u32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: isize) -> isize;
    fn CreateCompatibleBitmap(hdc: isize, w: i32, h: i32) -> isize;
    fn SelectObject(hdc: isize, obj: isize) -> isize;
    fn BitBlt(dst: isize, x: i32, y: i32, w: i32, h: i32, src: isize, sx: i32, sy: i32, rop: u32) -> i32;
    fn DeleteObject(obj: isize) -> i32;
    fn DeleteDC(hdc: isize) -> i32;
    fn GetDIBits(hdc: isize, bmp: isize, start: u32, lines: u32, bits: *mut u8, bmi: *mut BitmapInfo, usage: u32) -> i32;
}

#[repr(C)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: isize,
        op: *const u16,
        file: *const u16,
        params: *const u16,
        dir: *const u16,
        show: i32,
    ) -> isize;
    fn SHGetKnownFolderPath(
        rfid: *const Guid,
        flags: u32,
        token: isize,
        ppsz_path: *mut *mut u16,
    ) -> i32;
    fn SHChangeNotify(
        w_event_id: i32,
        u_flags: u32,
        dw_item1: *const std::ffi::c_void,
        dw_item2: *const std::ffi::c_void,
    );
}

#[link(name = "ole32")]
extern "system" {
    fn CoTaskMemFree(pv: *mut std::ffi::c_void);
}

#[link(name = "advapi32")]
extern "system" {
    fn RegCreateKeyExW(
        hkey: isize,
        sub_key: *const u16,
        reserved: u32,
        class: *const u16,
        options: u32,
        sam_desired: u32,
        sec_attr: *const std::ffi::c_void,
        result: *mut isize,
        disposition: *mut u32,
    ) -> i32;
    fn RegSetValueExW(
        hkey: isize,
        value_name: *const u16,
        reserved: u32,
        dw_type: u32,
        data: *const u8,
        cb_data: u32,
    ) -> i32;
    fn RegDeleteTreeW(hkey: isize, sub_key: *const u16) -> i32;
    fn RegCloseKey(hkey: isize) -> i32;
}

/// 用系统默认程序打开文件 / 文件夹 / 网址。
/// 不经过 `cmd /C start`，路径里出现 & ^ % " 时不会被命令解释器拆坏。
pub fn shell_open(target: &str) -> Result<(), String> {
    let wide: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
    let op: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let ret = unsafe {
        ShellExecuteW(
            0,
            op.as_ptr(),
            wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if ret as isize > 32 {
        Ok(())
    } else {
        Err(format!("ShellExecuteW 返回 {}", ret as isize))
    }
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct BitmapInfoHeader {
    bi_size: u32,
    bi_width: i32,
    bi_height: i32,
    bi_planes: u16,
    bi_bit_count: u16,
    bi_compression: u32,
    bi_size_image: u32,
    bi_x_pels_per_meter: i32,
    bi_y_pels_per_meter: i32,
    bi_clr_used: u32,
    bi_clr_important: u32,
}

#[repr(C)]
struct BitmapInfo {
    header: BitmapInfoHeader,
    colors: [u32; 3],
}

const SRCCOPY: u32 = 0x00CC_0020;
const CAPTUREBLT: u32 = 0x4000_0000;
const DIB_RGB_COLORS: u32 = 0;
const SM_SWAPBUTTON: i32 = 23;
const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;

const WH_KEYBOARD_LL: i32 = 13;
const WM_KEYDOWN: u32 = 0x0100;
const WM_KEYUP: u32 = 0x0101;
const WM_SYSKEYDOWN: u32 = 0x0104;
const WM_SYSKEYUP: u32 = 0x0105;
const PM_NOREMOVE: u32 = 0x0000;
const WM_CLIPBOARDUPDATE: u32 = 0x031D;
const WM_APP_SYNC_CLIP: u32 = 0x8001;
const WM_APP_TOGGLE_HOOK: u32 = 0x8002;
const WM_APP_QUIT_HOOK: u32 = 0x8003;
const HWND_MESSAGE: isize = -3;

const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
const DWMWA_CLOAKED: u32 = 14;
const MONITOR_DEFAULTTONEAREST: u32 = 2;
const GWL_STYLE: i32 = -16;
const GWL_EXSTYLE: i32 = -20;
const WS_CAPTION: i32 = 0x00C00000;
const WS_EX_TOPMOST: i32 = 0x0000_0008;
const WS_EX_TRANSPARENT: i32 = 0x0000_0020;
const WS_EX_TOOLWINDOW: i32 = 0x0000_0080;
const WS_EX_LAYERED: i32 = 0x0008_0000;
const WS_EX_NOACTIVATE: i32 = 0x0800_0000;
const SW_SHOWNOACTIVATE: i32 = 4;
const SW_RESTORE: i32 = 9;
const CF_UNICODETEXT: u32 = 13;
const CF_HDROP: u32 = 15;
const GW_HWNDPREV: u32 = 3;
const GW_OWNER: u32 = 4;

const HWND_TOPMOST: isize = -1;
const HWND_NOTOPMOST: isize = -2;
const SWP_NOSIZE: u32 = 0x0001;
const SWP_NOMOVE: u32 = 0x0002;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_FRAMECHANGED: u32 = 0x0020;
const SWP_SHOWWINDOW: u32 = 0x0040;
const SWP_NOOWNERZORDER: u32 = 0x0200;
const SWP_ASYNCWINDOWPOS: u32 = 0x4000;

const EVENT_SYSTEM_FOREGROUND: u32 = 0x0003;
const EVENT_OBJECT_SHOW: u32 = 0x8002;
const EVENT_OBJECT_REORDER: u32 = 0x8004;
const OBJID_WINDOW: i32 = 0;
const WINEVENT_OUTOFCONTEXT: u32 = 0x0000;
const WINEVENT_SKIPOWNPROCESS: u32 = 0x0002;
const MAPVK_VSC_TO_VK_EX: u32 = 3;

#[derive(Clone, Copy)]
struct KeyEvent {
    vk: u32,
    scan: u32,
    flags: u32,
    shift: bool,
    ctrl: bool,
    alt: bool,
    caps: bool,
}

#[derive(Clone, Copy)]
enum ClipCmd {
    Reseed,
    Update(u64),
    Quit,
}

static KEY_TX: OnceLock<mpsc::SyncSender<KeyEvent>> = OnceLock::new();
static KEY_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static Z_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static CLIP_HWND: AtomicIsize = AtomicIsize::new(0);
static CLIP_TX: OnceLock<mpsc::Sender<ClipCmd>> = OnceLock::new();
static CLIP_SEQ: AtomicU64 = AtomicU64::new(0);
static CLIP_STOP: AtomicBool = AtomicBool::new(false);
static Z_EVENT_LAST_MS: AtomicU64 = AtomicU64::new(0);
static PET_HWND: AtomicIsize = AtomicIsize::new(0);
static PET_HWNDS: OnceLock<std::sync::Mutex<Vec<isize>>> = OnceLock::new();
static FX_HWND: AtomicIsize = AtomicIsize::new(0);
static SOCK_HWND: AtomicIsize = AtomicIsize::new(0);
static SHOT_HWND: AtomicIsize = AtomicIsize::new(0);
static TASKBAR_GUARD: AtomicBool = AtomicBool::new(true);
static TASKBAR_RECHECK_ACTIVE: AtomicBool = AtomicBool::new(false);
static PIN_TOPMOST: AtomicBool = AtomicBool::new(false);
static PET_VISIBLE: AtomicBool = AtomicBool::new(false);
static Z_EPOCH: OnceLock<Instant> = OnceLock::new();
/// 每只桌宠各自的抬升节流（旧实现全局共享，多只时同一轮只有第一只被抬）
static Z_LAST_RAISE: OnceLock<std::sync::Mutex<std::collections::HashMap<isize, u64>>> =
    OnceLock::new();
/// 键盘/剪贴板采集开关下沉到 Rust：关掉或桌宠隐藏时钩子真正卸载，不拦截/不上报
static KEY_ENABLED: AtomicBool = AtomicBool::new(true);
static CLIP_ENABLED: AtomicBool = AtomicBool::new(true);
static MOD_SHIFT: AtomicBool = AtomicBool::new(false);
static MOD_CTRL: AtomicBool = AtomicBool::new(false);
static MOD_ALT: AtomicBool = AtomicBool::new(false);

#[inline]
fn key_hook_wanted() -> bool {
    KEY_ENABLED.load(Ordering::SeqCst) && PET_VISIBLE.load(Ordering::SeqCst)
}

pub fn set_key_enabled(on: bool) {
    let prev = KEY_ENABLED.swap(on, Ordering::SeqCst);
    if prev != on {
        let tid = KEY_THREAD_ID.load(Ordering::Acquire);
        if tid != 0 {
            unsafe {
                PostThreadMessageW(tid, WM_APP_TOGGLE_HOOK, if key_hook_wanted() { 1 } else { 0 }, 0);
            }
        }
    }
}

pub fn set_pet_visible(visible: bool) {
    let prev = PET_VISIBLE.swap(visible, Ordering::SeqCst);
    if prev != visible {
        let tid = KEY_THREAD_ID.load(Ordering::Acquire);
        if tid != 0 {
            unsafe {
                PostThreadMessageW(tid, WM_APP_TOGGLE_HOOK, if key_hook_wanted() { 1 } else { 0 }, 0);
            }
        }
    }
}

pub fn set_clip_enabled(on: bool) {
    let prev = CLIP_ENABLED.swap(on, Ordering::SeqCst);
    if on && !prev {
        if let Some(tx) = CLIP_TX.get() {
            let _ = tx.send(ClipCmd::Reseed);
        }
    }
    if prev != on || on {
        let hwnd = CLIP_HWND.load(Ordering::Acquire);
        if hwnd != 0 {
            unsafe {
                PostMessageW(hwnd, WM_APP_SYNC_CLIP, if on { 1 } else { 0 }, 0);
            }
        }
    }
}

pub fn shutdown_hooks() {
    CLIP_STOP.store(true, Ordering::SeqCst);
    if let Some(tx) = CLIP_TX.get() {
        let _ = tx.send(ClipCmd::Quit);
    }
    let ktid = KEY_THREAD_ID.load(Ordering::Acquire);
    if ktid != 0 {
        unsafe { PostThreadMessageW(ktid, WM_APP_QUIT_HOOK, 0, 0); }
    }
    let ztid = Z_THREAD_ID.load(Ordering::Acquire);
    if ztid != 0 {
        unsafe { PostThreadMessageW(ztid, WM_APP_QUIT_HOOK, 0, 0); }
    }
    let chwnd = CLIP_HWND.load(Ordering::Acquire);
    if chwnd != 0 {
        unsafe { PostMessageW(chwnd, WM_APP_QUIT_HOOK, 0, 0); }
    }
}

/// 任务栏遮挡保护开关（pet.ini: taskbar_guard）
pub fn set_taskbar_guard(on: bool) {
    TASKBAR_GUARD.store(on, Ordering::Relaxed);
}

pub fn taskbar_guard() -> bool {
    TASKBAR_GUARD.load(Ordering::Relaxed)
}

/// 全屏置顶开关（pet.ini: pin_topmost）
pub fn set_pin_topmost(on: bool) {
    PIN_TOPMOST.store(on, Ordering::Relaxed);
}

pub fn register_pet_hwnd(hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    let list = PET_HWNDS.get_or_init(|| std::sync::Mutex::new(Vec::new()));
    if let Ok(mut v) = list.lock() {
        if !v.contains(&hwnd) {
            v.push(hwnd);
        }
        v.retain(|&h| unsafe { IsWindow(h) } != 0);
    }
}

fn is_pet_hwnd(hwnd: isize) -> bool {
    if hwnd == 0 {
        return false;
    }
    if hwnd == PET_HWND.load(Ordering::Relaxed) {
        return true;
    }
    PET_HWNDS
        .get()
        .and_then(|m| m.lock().ok())
        .map(|v| v.contains(&hwnd))
        .unwrap_or(false)
}

fn wide(s: &str) -> Vec<u16> {
    let mut v: Vec<u16> = s.encode_utf16().collect();
    v.push(0);
    v
}

fn class_of(hwnd: isize) -> String {
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), 256) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn ours(hwnd: isize) -> bool {
    if hwnd == 0 {
        return false;
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    pid == unsafe { GetCurrentProcessId() }
}

const SHELL_CLASS: [&str; 7] = [
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
    "PetWndClass",
    "Tauri Window",
];

fn visual_rect(hwnd: isize) -> Option<Rect> {
    let mut r = Rect::default();
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut r as *mut Rect).cast(),
            std::mem::size_of::<Rect>() as u32,
        )
    };
    if hr == 0 && r.right > r.left && r.bottom > r.top {
        return Some(r);
    }
    if unsafe { GetWindowRect(hwnd, &mut r) } != 0 {
        return Some(r);
    }
    None
}

fn is_cloaked(hwnd: isize) -> bool {
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
        )
    };
    hr == 0 && cloaked != 0
}

fn valid_target_rect(hwnd: isize) -> Option<Rect> {
    if hwnd == 0 || ours(hwnd) {
        return None;
    }
    unsafe {
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return None;
        }
    }
    if is_cloaked(hwnd) {
        return None;
    }
    let cls = class_of(hwnd);
    if SHELL_CLASS.contains(&cls.as_str()) {
        return None;
    }
    let r = visual_rect(hwnd)?;
    let w = (r.right - r.left) as f64;
    let h = (r.bottom - r.top) as f64;
    if w < 200.0 || h < 120.0 {
        return None;
    }
    Some(r)
}

/// 窗口是否已关闭、隐藏、最小化或处于其他虚拟桌面（吸附目标消失判定）
pub fn window_gone(id: i64) -> bool {
    if id == 0 { return false; }
    let hwnd = id as isize;
    unsafe {
        IsWindow(hwnd) == 0
            || IsWindowVisible(hwnd) == 0
            || IsIconic(hwnd) != 0
            || is_cloaked(hwnd)
    }
}

/// 全局光标物理像素坐标
pub fn cursor_desktop() -> Option<(f64, f64)> {
    let mut p = Point::default();
    if unsafe { GetCursorPos(&mut p) } == 0 {
        return None;
    }
    Some((p.x as f64, p.y as f64))
}

/// 前台有效窗口的可视矩形、所在显示器物理边界与全屏判定
pub fn foreground_info() -> Option<ForegroundInfo> {
    let hwnd = unsafe { GetForegroundWindow() };
    let r = valid_target_rect(hwnd)?;
    let hmon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    let mut mi = MonitorInfo {
        cb_size: std::mem::size_of::<MonitorInfo>() as u32,
        rc_monitor: Rect::default(),
        rc_work: Rect::default(),
        dw_flags: 0,
    };
    if hmon == 0 || unsafe { GetMonitorInfoW(hmon, &mut mi) } == 0 {
        return None;
    }
    let m = mi.rc_monitor;
    let wa = mi.rc_work;
    let covers = r.left <= m.left + 2
        && r.top <= m.top + 2
        && r.right >= m.right - 2
        && r.bottom >= m.bottom - 2;
    // 全屏判定必须同时满足「铺满整块显示器」+「没有标题栏」。
    // 旧实现在任务栏不是自动隐藏时只要铺满屏幕就算全屏，
    // 某些最大化窗口（无边框 IDE / 播放器暖场页）会被误判，
    // 桌宠随即被自动隐藏，用户看到的就是「大壮莫名其妙不见了」
    let is_fullscreen = if covers {
        let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) };
        (style & WS_CAPTION) != WS_CAPTION
    } else {
        false
    };
    let _ = wa;
    Some(ForegroundInfo {
        rect: (
            r.left as f64,
            r.top as f64,
            (r.right - r.left) as f64,
            (r.bottom - r.top) as f64,
        ),
        mon_bounds: (
            m.left as f64,
            m.top as f64,
            (m.right - m.left) as f64,
            (m.bottom - m.top) as f64,
        ),
        mon_work: (
            wa.left as f64,
            wa.top as f64,
            (wa.right - wa.left) as f64,
            (wa.bottom - wa.top) as f64,
        ),
        is_fullscreen,
        id: hwnd as i64,
    })
}

/// 顶边靠近锚点、且与桌宠水平区间重叠的最上层未被遮挡有效窗口（拖拽吸附用，z序枚举）。
pub fn window_at(x0: f64, x1: f64, y: f64, tol: f64) -> Option<ForegroundInfo> {
    struct Ctx {
        x0: i32,
        x1: i32,
        y: i32,
        tol: i32,
        found: isize,
        occluders: Vec<Rect>,
    }
    fn top_edge_occluded(r: &Rect, x0: i32, x1: i32, occluders: &[Rect]) -> bool {
        let sx0 = r.left.max(x0);
        let sx1 = r.right.min(x1);
        if sx1 <= sx0 {
            return false;
        }
        // 检查桌面水平交叠段的顶边是否被任意上层不透明窗口完整遮挡
        occluders.iter().any(|o| {
            o.left <= sx0 && o.right >= sx1 && o.top <= r.top + 8 && o.bottom >= r.top + 8
        })
    }
    unsafe extern "system" fn cb(hwnd: isize, param: isize) -> i32 {
        let ctx = &mut *(param as *mut Ctx);
        if IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 && !ours(hwnd) && !is_cloaked(hwnd) {
            if let Some(r) = valid_target_rect(hwnd) {
                if ctx.x1 > r.left && ctx.x0 < r.right && (ctx.y - r.top).abs() <= ctx.tol {
                    if !top_edge_occluded(&r, ctx.x0, ctx.x1, &ctx.occluders) {
                        ctx.found = hwnd;
                        return 0;
                    }
                }
                if ctx.occluders.len() < 32 {
                    ctx.occluders.push(r);
                }
            }
        }
        1
    }
    let mut ctx = Ctx {
        x0: x0 as i32,
        x1: x1 as i32,
        y: y as i32,
        tol: tol.max(0.0) as i32,
        found: 0,
        occluders: Vec::new(),
    };
    unsafe { EnumWindows(cb, &mut ctx as *mut Ctx as isize) };
    if ctx.found == 0 { return None; }
    let r = valid_target_rect(ctx.found)?;
    Some(ForegroundInfo {
        rect: (r.left as f64, r.top as f64, (r.right - r.left) as f64, (r.bottom - r.top) as f64),
        mon_bounds: (0.0, 0.0, 0.0, 0.0), mon_work: (0.0, 0.0, 0.0, 0.0), is_fullscreen: false, id: ctx.found as i64,
    })
}

/// 原子设置窗口物理位置（以及可选的物理尺寸），避免拆成两次 SetWindowPos 触发跨屏 DPI 跳变
pub fn set_hwnd_rect(hwnd: isize, x: i32, y: i32, w: i32, h: i32, resize: bool) {
    if hwnd == 0 {
        return;
    }
    // 纯移动（抛飞/拖拽每帧）走异步投递：同步 SetWindowPos 会等窗口线程处理
    // WM_WINDOWPOSCHANGING，WebView2 繁忙时 IPC 往返抖动、窗口位置一顿一跳
    let flags = SWP_NOZORDER | SWP_NOACTIVATE
        | if resize { 0 } else { SWP_NOSIZE | SWP_ASYNCWINDOWPOS };
    unsafe {
        SetWindowPos(hwnd, 0, x, y, w.max(1), h.max(1), flags);
    }
}

fn sync_window_topmost(hwnd: isize) {
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS;
    unsafe {
        SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
    }
}

/// 刷新 Win32 窗口样式与命中测试缓存（配合 Tauri set_ignore_cursor_events 使用，不私自改写 GWL_EXSTYLE）
pub fn refresh_window_frame(hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    unsafe {
        SetWindowPos(
            hwnd,
            0,
            0,
            0,
            0,
            0,
            SWP_NOMOVE
                | SWP_NOSIZE
                | SWP_NOZORDER
                | SWP_NOACTIVATE
                | SWP_FRAMECHANGED
                | SWP_ASYNCWINDOWPOS,
        );
    }
}

fn is_taskbar_or_preview_class(cls: &str) -> bool {
    matches!(
        cls,
        "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "TaskListThumbnailWnd"
            | "TaskListOverlayWnd"
    )
}

fn is_z_overlay_exempt_class(cls: &str) -> bool {
    matches!(
        cls,
        "Progman"
            | "WorkerW"
            | "IME"
            | "MSCTFIME UI"
            | "tooltips_class32"
            | "Windows.UI.Core.CoreWindow"
            | "ApplicationFrameInputSinkWindow"
            | "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "NotifyIconOverflowWindow"
            | "Xaml_WindowedPopupClass"
    )
}

fn rects_intersect(a: &Rect, b: &Rect) -> bool {
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

/// 鼠标主键当前是否按下（兼容 Windows 左手习惯交换主副键）
pub fn lbutton_down() -> bool {
    unsafe {
        let vk = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { 0x02 } else { 0x01 };
        (GetAsyncKeyState(vk) as i16) < 0
    }
}

/// 鼠标副键（逻辑右键）当前是否按下
pub fn rbutton_down() -> bool {
    unsafe {
        let vk = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { 0x01 } else { 0x02 };
        (GetAsyncKeyState(vk) as i16) < 0
    }
}

fn live_pet_hwnds() -> Vec<isize> {
    let mut out = PET_HWNDS
        .get()
        .and_then(|m| m.lock().ok())
        .map(|v| v.clone())
        .unwrap_or_default();
    let main = PET_HWND.load(Ordering::Relaxed);
    if main != 0 && !out.contains(&main) {
        out.insert(0, main);
    }
    out.retain(|&h| h != 0 && unsafe { IsWindow(h) } != 0);
    out
}

/// 把非置顶的设置面板拉到普通应用最前并尝试激活焦点，同时不遮挡置顶桌宠
pub fn bring_window_to_front(hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER;
    unsafe {
        // 面板已打开但被最小化时 show/SetWindowPos 不恢复，必须先 SW_RESTORE
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        }
        // 先瞬时放进 TOPMOST 再撤回 NOTOPMOST：能干净地越过全屏/普通窗口 Z 序，
        // 同时保证设置页本身不留 TOPMOST，让桌宠依然盖在设置页与任务栏之上
        SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags | SWP_NOACTIVATE);
        SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
        let fg = GetForegroundWindow();
        let target_tid = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());
        let fg_tid = if fg != 0 {
            GetWindowThreadProcessId(fg, std::ptr::null_mut())
        } else {
            0
        };
        if fg != 0 && fg != hwnd && fg_tid != 0 && target_tid != 0 && fg_tid != target_tid && IsHungAppWindow(fg) == 0 {
            let attached = AttachThreadInput(fg_tid, target_tid, 1) != 0;
            SetForegroundWindow(hwnd);
            if attached {
                AttachThreadInput(fg_tid, target_tid, 0);
            }
        } else {
            SetForegroundWindow(hwnd);
        }
    }
    let pin = PIN_TOPMOST.load(Ordering::Relaxed);
    let guard = TASKBAR_GUARD.load(Ordering::Relaxed);
    for pet in live_pet_hwnds() {
        if pin {
            ensure_pin_topmost(pet, None);
        } else {
            ensure_above_taskbar(pet, None, guard);
        }
    }
}

pub fn set_fx_hwnd(hwnd: isize) {
    FX_HWND.store(hwnd, Ordering::Relaxed);
}

pub fn set_sock_hwnd(hwnd: isize) {
    SOCK_HWND.store(hwnd, Ordering::Relaxed);
}

pub fn set_shot_hwnd(hwnd: isize) {
    SHOT_HWND.store(hwnd, Ordering::Relaxed);
}

pub fn bring_topmost_no_activate(hwnd: isize) {
    if hwnd == 0 {
        return;
    }
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS;
    unsafe {
        SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
    }
}

/// 以不抢焦点/不激活的方式显示窗口，并按需附加穿透样式（飞袜等覆盖窗避免触发 panel blur）
pub fn show_window_no_activate(hwnd: isize, topmost: bool, click_through: bool) {
    if hwnd == 0 {
        return;
    }
    unsafe {
        let mut ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
        ex |= WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
        if click_through {
            ex |= WS_EX_TRANSPARENT | WS_EX_LAYERED;
        }
        SetWindowLongW(hwnd, GWL_EXSTYLE, ex);
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        let z = if topmost { HWND_TOPMOST } else { 0 };
        let zflag = if topmost { 0 } else { SWP_NOZORDER };
        SetWindowPos(
            hwnd,
            z,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER | zflag,
        );
    }
}

/// 防止任务栏或预览缩略图压住桌宠：只有当失去置顶或任务栏确实排在桌宠上方时才抬升，
/// 避免坐于任务栏上时每秒10次反复抢 TOPMOST 压住输入法候选窗或画中画，且始终避让系统右键菜单。
pub fn ensure_above_taskbar(pet_hwnd: isize, _panel_hwnd: Option<isize>, guard: bool) {
    ensure_above_taskbar_ex(pet_hwnd, guard, false);
}

fn ensure_above_taskbar_ex(pet_hwnd: isize, guard: bool, immediate: bool) {
    if pet_hwnd == 0 || unsafe { IsWindowVisible(pet_hwnd) } == 0 {
        return;
    }
    let ex_style = unsafe { GetWindowLongW(pet_hwnd, GWL_EXSTYLE) };
    let lost_topmost = (ex_style & WS_EX_TOPMOST) == 0;
    let mut behind_taskbar = false;
    let mut menu_above = false;
    if !lost_topmost {
        let mut cur = unsafe { GetWindow(pet_hwnd, GW_HWNDPREV) };
        let mut steps = 0;
        while cur != 0 && steps < 256 {
            if unsafe { IsWindowVisible(cur) } != 0 && !ours(cur) {
                let top = (unsafe { GetWindowLongW(cur, GWL_EXSTYLE) } & WS_EX_TOPMOST) != 0;
                if top {
                    let cls = class_of(cur);
                    if cls == "#32768" {
                        // 系统右键菜单等临时弹出菜单允许覆盖在桌宠之上
                        menu_above = true;
                        break;
                    }
                    if guard && is_taskbar_or_preview_class(&cls) {
                        // 仅任务栏/预览确实与桌宠矩形相交时才抬升，避免全屏看图等
                        // 场景下任务栏 Z 序在上就周期性抢 TOPMOST 与全屏窗交替闪烁
                        if let (Some(pr), Some(cr)) = (&visual_rect(pet_hwnd), &visual_rect(cur)) {
                            if rects_intersect(pr, cr) {
                                behind_taskbar = true;
                            }
                        }
                    }
                }
            }
            cur = unsafe { GetWindow(cur, GW_HWNDPREV) };
            steps += 1;
        }
    }
    if !menu_above && (lost_topmost || behind_taskbar) {
        let throttle = if immediate || lost_topmost || behind_taskbar { 0 } else { 40 };
        raise_topmost_pair_ex(pet_hwnd, throttle, false);
    }
}

fn schedule_taskbar_recheck() {
    if TASKBAR_RECHECK_ACTIVE
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    std::thread::spawn(|| {
        for delay_ms in [16u64, 40u64, 70u64] {
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            if !PET_VISIBLE.load(Ordering::Relaxed) {
                break;
            }
            let pin = PIN_TOPMOST.load(Ordering::Relaxed);
            let guard = TASKBAR_GUARD.load(Ordering::Relaxed);
            if !pin && !guard {
                break;
            }
            for pet in live_pet_hwnds() {
                if pin {
                    ensure_pin_topmost(pet, None);
                } else {
                    ensure_above_taskbar_ex(pet, guard, true);
                }
            }
        }
        TASKBAR_RECHECK_ACTIVE.store(false, Ordering::Release);
    });
}

/// 开启「全屏置顶」时：在避免抢夺系统右键菜单与输入法浮层的前提下，将桌宠保持在遮挡它的任务栏/全屏/普通窗口之上
pub fn ensure_pin_topmost(pet_hwnd: isize, _panel_hwnd: Option<isize>) {
    if pet_hwnd == 0 || unsafe { IsWindowVisible(pet_hwnd) } == 0 {
        return;
    }
    let ex_style = unsafe { GetWindowLongW(pet_hwnd, GWL_EXSTYLE) };
    let lost_topmost = (ex_style & WS_EX_TOPMOST) == 0;
    let pet_r = visual_rect(pet_hwnd);
    let mut obscured = false;
    let mut behind_taskbar = false;
    let mut obscured_fullscreen = false;
    let mut cur = unsafe { GetWindow(pet_hwnd, GW_HWNDPREV) };
    let mut steps = 0;
    while cur != 0 && steps < 256 {
        if unsafe { IsWindowVisible(cur) } != 0 && !ours(cur) && !is_cloaked(cur) {
            let cls = class_of(cur);
            if cls == "#32768" {
                return;
            }
            if is_taskbar_or_preview_class(&cls) {
                if let (Some(pr), Some(cr)) = (&pet_r, &visual_rect(cur)) {
                    if rects_intersect(pr, cr) {
                        behind_taskbar = true;
                        obscured = true;
                    }
                }
            } else if !is_z_overlay_exempt_class(&cls) {
                if let (Some(pr), Some(cr)) = (&pet_r, &visual_rect(cur)) {
                    if rects_intersect(pr, cr) {
                        obscured = true;
                        let hmon = unsafe { MonitorFromWindow(cur, MONITOR_DEFAULTTONEAREST) };
                        let mut mi = MonitorInfo {
                            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                            rc_monitor: Rect::default(),
                            rc_work: Rect::default(),
                            dw_flags: 0,
                        };
                        if hmon != 0 && unsafe { GetMonitorInfoW(hmon, &mut mi) } != 0 {
                            let mr = mi.rc_monitor;
                            if cr.left <= mr.left + 2
                                && cr.top <= mr.top + 2
                                && cr.right >= mr.right - 2
                                && cr.bottom >= mr.bottom - 2
                            {
                                obscured_fullscreen = true;
                            }
                        }
                    }
                }
            }
        }
        cur = unsafe { GetWindow(cur, GW_HWNDPREV) };
        steps += 1;
    }
    if lost_topmost || obscured {
        // 失去 TOPMOST 或真正被全屏窗压住时才 NOTOPMOST->TOPMOST 重申；
        // 被任务栏压住时绝不能先降为 NOTOPMOST（否则会瞬间落到任务栏后面），直接 0ms 节流抬升到 TOPMOST。
        let need_reassert = lost_topmost || (obscured_fullscreen && !behind_taskbar);
        let throttle = if lost_topmost || behind_taskbar { 0 } else { 120 };
        raise_topmost_pair_ex(pet_hwnd, throttle, need_reassert);
    }
}

/// 切换全屏窗口或刚开启全屏置顶时，立即重申一次 TOPMOST（若已在 TOPMOST 层则不再先降层，防止被任务栏抢压）
pub fn force_pin_topmost(pet_hwnd: isize) {
    if pet_hwnd == 0 || unsafe { IsWindowVisible(pet_hwnd) } == 0 {
        return;
    }
    let mut cur = unsafe { GetWindow(pet_hwnd, GW_HWNDPREV) };
    let mut steps = 0;
    while cur != 0 && steps < 32 {
        if unsafe { IsWindowVisible(cur) } != 0 && !ours(cur) && class_of(cur) == "#32768" {
            return;
        }
        cur = unsafe { GetWindow(cur, GW_HWNDPREV) };
        steps += 1;
    }
    let lost_topmost = (unsafe { GetWindowLongW(pet_hwnd, GWL_EXSTYLE) } & WS_EX_TOPMOST) == 0;
    raise_topmost_pair_ex(pet_hwnd, 0, lost_topmost);
}

fn raise_topmost_pair_ex(pet_hwnd: isize, throttle_ms: u64, reassert: bool) {
    if throttle_ms > 0 {
        let epoch = Z_EPOCH.get_or_init(Instant::now);
        let now_ms = epoch.elapsed().as_millis() as u64 + 1;
        let map = Z_LAST_RAISE.get_or_init(|| std::sync::Mutex::new(Default::default()));
        let Ok(mut map) = map.lock() else { return };
        let prev_ms = map.get(&pet_hwnd).copied().unwrap_or(0);
        if now_ms.saturating_sub(prev_ms) < throttle_ms {
            return;
        }
        if map.len() > 64 {
            map.retain(|_, t| now_ms.saturating_sub(*t) < 60_000);
        }
        map.insert(pet_hwnd, now_ms);
    }
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS;
    unsafe {
        if reassert {
            SetWindowPos(pet_hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
        }
        SetWindowPos(pet_hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
        // 特效层（圆环菜单）、飞袜层与截图覆盖层必须保持在桌宠之上，不能被抬升的桌宠盖住
        for overlay in [
            SOCK_HWND.load(Ordering::Relaxed),
            FX_HWND.load(Ordering::Relaxed),
            SHOT_HWND.load(Ordering::Relaxed),
        ] {
            if overlay != 0 && IsWindow(overlay) != 0 && IsWindowVisible(overlay) != 0 {
                sync_window_topmost(overlay);
            }
        }
    }
}

unsafe extern "system" fn z_event_proc(
    _hook: isize,
    event: u32,
    hwnd: isize,
    id_object: i32,
    _id_child: i32,
    _event_thread: u32,
    _event_time: u32,
) {
    if id_object != OBJID_WINDOW || !PET_VISIBLE.load(Ordering::Relaxed) {
        return;
    }
    let pin = PIN_TOPMOST.load(Ordering::Relaxed);
    let guard = TASKBAR_GUARD.load(Ordering::Relaxed);
    if !pin && !guard && event != EVENT_SYSTEM_FOREGROUND {
        return;
    }
    let trigger = if event == EVENT_SYSTEM_FOREGROUND || event == EVENT_OBJECT_REORDER {
        true
    } else if event == EVENT_OBJECT_SHOW {
        hwnd != 0 && is_taskbar_or_preview_class(&class_of(hwnd))
    } else {
        false
    };
    if !trigger {
        return;
    }
    if event != EVENT_SYSTEM_FOREGROUND {
        let epoch = Z_EPOCH.get_or_init(Instant::now);
        let now_ms = epoch.elapsed().as_millis() as u64 + 1;
        let prev = Z_EVENT_LAST_MS.load(Ordering::Relaxed);
        if now_ms.saturating_sub(prev) < 16 {
            return;
        }
        Z_EVENT_LAST_MS.store(now_ms, Ordering::Relaxed);
    }
    let taskbar_fg = event == EVENT_SYSTEM_FOREGROUND
        && hwnd != 0
        && is_taskbar_or_preview_class(&class_of(hwnd));
    for pet in live_pet_hwnds() {
        if pin {
            if event == EVENT_SYSTEM_FOREGROUND {
                force_pin_topmost(pet);
            } else {
                ensure_pin_topmost(pet, None);
            }
        } else {
            ensure_above_taskbar_ex(pet, guard, event == EVENT_SYSTEM_FOREGROUND);
        }
    }
    if taskbar_fg && (pin || guard) {
        schedule_taskbar_recheck();
    }
}

/// 通过 WinEventHook 实时监听前台切换、任务栏 Z-order 重排与缩略图弹出，毫秒级保住置顶
pub fn start_zorder_guard(pet_hwnd: isize, _panel_hwnd: isize) {
    PET_HWND.store(pet_hwnd, Ordering::Relaxed);
    register_pet_hwnd(pet_hwnd);
    std::thread::spawn(|| unsafe {
        let mut msg: Msg = std::mem::zeroed();
        let _ = PeekMessageW(&mut msg, 0, 0, 0, PM_NOREMOVE);
        Z_THREAD_ID.store(GetCurrentThreadId(), Ordering::Release);
        let fg_hook = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            0,
            z_event_proc,
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        );
        let show_hook = SetWinEventHook(
            EVENT_OBJECT_SHOW,
            EVENT_OBJECT_SHOW,
            0,
            z_event_proc,
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        );
        let reorder_hook = SetWinEventHook(
            EVENT_OBJECT_REORDER,
            EVENT_OBJECT_REORDER,
            0,
            z_event_proc,
            0,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        );
        if fg_hook == 0 && show_hook == 0 && reorder_hook == 0 {
            return;
        }
        while GetMessageW(&mut msg, 0, 0, 0) > 0 {
            if msg.message == WM_APP_QUIT_HOOK {
                break;
            }
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        if fg_hook != 0 { let _ = UnhookWinEvent(fg_hook); }
        if show_hook != 0 { let _ = UnhookWinEvent(show_hook); }
        if reorder_hook != 0 { let _ = UnhookWinEvent(reorder_hook); }
    });
}

fn vk_text(ev: KeyEvent, fg: isize) -> Option<String> {
    // 中文输入法（IME）组词期间系统钩子会收到 VK_PROCESSKEY (0xE5)，
    // 通过扫描码反解真实物理键，避免打开中文输入法时打字动画与气泡完全失效
    let vk = if ev.vk == 0xE5 {
        let vsc_ext = (ev.scan & 0xFF) | if (ev.flags & 0x01) != 0 { 0xE000 } else { 0 };
        let m1 = unsafe { MapVirtualKeyW(vsc_ext, MAPVK_VSC_TO_VK_EX) };
        if m1 != 0 && m1 != 0xE5 {
            m1
        } else {
            let m2 = unsafe { MapVirtualKeyW(ev.scan & 0xFF, MAPVK_VSC_TO_VK_EX) };
            if m2 != 0 && m2 != 0xE5 { m2 } else { ev.vk }
        }
    } else {
        ev.vk
    };
    let special = match vk {
        0x20 => Some("␣"),
        0x0D => Some("⏎"),
        0x08 => Some("⌫"),
        0x09 => Some("⇥"),
        0x2E => Some("Del"),
        0x1B => Some("Esc"),
        0x25 => Some("←"),
        0x26 => Some("↑"),
        0x27 => Some("→"),
        0x28 => Some("↓"),
        0x24 => Some("Home"),
        0x23 => Some("End"),
        0x21 => Some("PgUp"),
        0x22 => Some("PgDn"),
        0x60..=0x69 => {
            const KP: [&str; 10] = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
            Some(KP[(vk - 0x60) as usize])
        }
        0x6A => Some("*"),
        0x6B => Some("+"),
        0x6D => Some("-"),
        0x6E => Some("."),
        0x6F => Some("/"),
        0x14 => Some("Caps"),
        0x2C => Some("PrtSc"),
        0x2D => Some("Ins"),
        _ => None,
    };
    if let Some(s) = special {
        return Some(s.to_string());
    }
    // 忽略纯修饰键
    if matches!(vk, 0x10 | 0x11 | 0x12 | 0x5B | 0x5C | 0xA0..=0xA5 | 0x5D) {
        return None;
    }
    // 非 AltGr 的 Ctrl/Alt 组合快捷键不落入字母气泡（如 Ctrl+C/Ctrl+V 不应冒出普通 c/v）
    if (ev.ctrl || ev.alt) && !(ev.ctrl && ev.alt) {
        return None;
    }
    unsafe {
        let mut state = [0u8; 256];
        if ev.shift {
            state[0x10] = 0x80;
        }
        if ev.ctrl {
            state[0x11] = 0x80;
        }
        if ev.alt {
            state[0x12] = 0x80;
        }
        if ev.caps {
            state[0x14] = 0x01;
        }
        let mut buf = [0u16; 8];
        let tid = if fg != 0 {
            GetWindowThreadProcessId(fg, std::ptr::null_mut())
        } else {
            0
        };
        let layout = GetKeyboardLayout(tid);
        // flags = 0x4 (Bit 2): 不改变当前线程键盘/死键状态
        let n = ToUnicodeEx(vk, ev.scan, state.as_ptr(), buf.as_mut_ptr(), 8, 1 << 2, layout);
        if n > 0 {
            let s = String::from_utf16_lossy(&buf[..n as usize]);
            let s = s.trim_matches(|c: char| c.is_control()).to_string();
            if !s.is_empty() {
                return Some(s);
            }
        }
        if (0x30..=0x5A).contains(&vk) {
            let ch = vk as u8 as char;
            if ch.is_ascii_alphanumeric() {
                let upper = ev.shift ^ ev.caps;
                return Some(if upper {
                    ch.to_uppercase().to_string()
                } else {
                    ch.to_lowercase().to_string()
                });
            }
        }
        if let Some(name) = vk_name(vk) {
            return Some(name.to_string());
        }
    }
    None
}

fn vk_name(vk: u32) -> Option<&'static str> {
    match vk {
        0x70 => Some("F1"),
        0x71 => Some("F2"),
        0x72 => Some("F3"),
        0x73 => Some("F4"),
        0x74 => Some("F5"),
        0x75 => Some("F6"),
        0x76 => Some("F7"),
        0x77 => Some("F8"),
        0x78 => Some("F9"),
        0x79 => Some("F10"),
        0x7A => Some("F11"),
        0x7B => Some("F12"),
        _ => None,
    }
}

unsafe extern "system" fn hook_proc(code: i32, wp: usize, lp: isize) -> isize {
    if code >= 0 {
        let kb = &*(lp as *const KeyHook);
        let msg_u = wp as u32;
        let is_down = msg_u == WM_KEYDOWN || msg_u == WM_SYSKEYDOWN;
        let is_up = msg_u == WM_KEYUP || msg_u == WM_SYSKEYUP;
        if is_down || is_up {
            match kb.vk_code {
                0x10 | 0xA0 | 0xA1 => MOD_SHIFT.store(is_down, Ordering::Relaxed),
                0x11 | 0xA2 | 0xA3 => MOD_CTRL.store(is_down, Ordering::Relaxed),
                0x12 | 0xA4 | 0xA5 => MOD_ALT.store(is_down, Ordering::Relaxed),
                _ => {}
            }
        }
        if is_down && key_hook_wanted() {
            let shift = MOD_SHIFT.load(Ordering::Relaxed) || ((GetAsyncKeyState(0x10) as u16 & 0x8000) != 0);
            let ctrl = MOD_CTRL.load(Ordering::Relaxed) || ((GetAsyncKeyState(0x11) as u16 & 0x8000) != 0);
            let alt = MOD_ALT.load(Ordering::Relaxed) || ((GetAsyncKeyState(0x12) as u16 & 0x8000) != 0);
            let caps = (GetKeyState(0x14) & 1) != 0;
            if let Some(tx) = KEY_TX.get() {
                let _ = tx.try_send(KeyEvent {
                    vk: kb.vk_code,
                    scan: kb.scan_code,
                    flags: kb.flags,
                    shift,
                    ctrl,
                    alt,
                    caps,
                });
            }
        }
    }
    CallNextHookEx(0, code, wp, lp)
}

pub fn foreground() -> isize {
    unsafe { GetForegroundWindow() }
}

pub fn restore_foreground(prev: isize) {
    if prev == 0 {
        return;
    }
    unsafe {
        SetForegroundWindow(prev);
    }
}

pub fn start_keyboard_hook(app: AppHandle) {
    let (tx, rx) = mpsc::sync_channel::<KeyEvent>(64);
    if KEY_TX.set(tx).is_err() {
        return;
    }
    std::thread::spawn(move || {
        while let Ok(ev) = rx.recv() {
            if !key_hook_wanted() {
                continue;
            }
            let fg = unsafe { GetForegroundWindow() };
            // 只跳过设置/校准器/截图等带输入的窗口，桌宠本体被点击激活时不抑制打字动画
            if ours(fg) && !is_pet_hwnd(fg) {
                continue;
            }
            if let Some(ch) = vk_text(ev, fg) {
                if ch.chars().count() <= 5 {
                    // 只发主宠窗口，不广播到 panel/calibrator 等每个 WebView
                    if let Some(pet) = app.get_webview_window("pet") {
                        let _ = pet.emit("key", serde_json::json!({ "ch": ch }));
                    }
                }
            }
        }
    });
    std::thread::spawn(|| unsafe {
        let mut msg: Msg = std::mem::zeroed();
        let _ = PeekMessageW(&mut msg, 0, 0, 0, PM_NOREMOVE);
        KEY_THREAD_ID.store(GetCurrentThreadId(), Ordering::Release);
        let hmod = GetModuleHandleW(std::ptr::null());
        let mut hook = if key_hook_wanted() {
            SetWindowsHookExW(WH_KEYBOARD_LL, hook_proc, hmod, 0)
        } else {
            0
        };
        while GetMessageW(&mut msg, 0, 0, 0) > 0 {
            if msg.message == WM_APP_QUIT_HOOK {
                break;
            }
            if msg.message == WM_APP_TOGGLE_HOOK {
                let want = key_hook_wanted();
                if want && hook == 0 {
                    hook = SetWindowsHookExW(WH_KEYBOARD_LL, hook_proc, hmod, 0);
                } else if !want && hook != 0 {
                    let _ = UnhookWindowsHookEx(hook);
                    hook = 0;
                }
                continue;
            }
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        if hook != 0 {
            let _ = UnhookWindowsHookEx(hook);
        }
    });
}

// 事件驱动剪贴板监听（WM_CLIPBOARDUPDATE）：只向防抖工作线程投递序号，不在 WndProc 同步抢剪贴板锁
fn spreadsheet_clip_formats() -> &'static [u32] {
    static FMTS: OnceLock<Vec<u32>> = OnceLock::new();
    FMTS.get_or_init(|| {
        ["Biff12", "Biff8", "XML Spreadsheet", "ET.Sheet"]
            .iter()
            .filter_map(|name| {
                let w = wide(name);
                let id = unsafe { RegisterClipboardFormatW(w.as_ptr()) };
                if id != 0 { Some(id) } else { None }
            })
            .collect()
    })
}

fn should_skip_clipboard_read() -> bool {
    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
            return true;
        }
        if IsClipboardFormatAvailable(CF_HDROP) != 0 {
            return true;
        }
        for &fmt in spreadsheet_clip_formats() {
            if IsClipboardFormatAvailable(fmt) != 0 {
                return true;
            }
        }
    }
    false
}

struct ClipState {
    listening: bool,
}

thread_local! {
    static CLIP_STATE: RefCell<Option<ClipState>> = const { RefCell::new(None) };
}

unsafe extern "system" fn clip_wnd_proc(
    hwnd: isize,
    msg: u32,
    wp: usize,
    lp: isize,
) -> isize {
    if msg == WM_APP_QUIT_HOOK {
        CLIP_STOP.store(true, Ordering::SeqCst);
        if let Some(tx) = CLIP_TX.get() {
            let _ = tx.send(ClipCmd::Quit);
        }
        CLIP_STATE.with(|slot| {
            if let Some(st) = slot.borrow_mut().as_mut() {
                if st.listening {
                    let _ = RemoveClipboardFormatListener(hwnd);
                    st.listening = false;
                }
            }
        });
        let _ = DestroyWindow(hwnd);
        PostQuitMessage(0);
        return 0;
    }
    if msg == WM_APP_SYNC_CLIP {
        let on = CLIP_ENABLED.load(Ordering::SeqCst);
        CLIP_STATE.with(|slot| {
            let mut slot = slot.borrow_mut();
            if let Some(st) = slot.as_mut() {
                if on {
                    if !st.listening {
                        st.listening = AddClipboardFormatListener(hwnd) != 0;
                    }
                } else if st.listening {
                    let _ = RemoveClipboardFormatListener(hwnd);
                    st.listening = false;
                }
            }
        });
        return 0;
    }
    if msg == WM_CLIPBOARDUPDATE {
        if !CLIP_ENABLED.load(Ordering::SeqCst) || should_skip_clipboard_read() {
            return 0;
        }
        if let Some(tx) = CLIP_TX.get() {
            let seq = CLIP_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
            let _ = tx.send(ClipCmd::Update(seq));
        }
        return 0;
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

pub fn start_clipboard_listener(app: AppHandle) {
    let (tx, rx) = mpsc::channel::<ClipCmd>();
    if CLIP_TX.set(tx).is_err() {
        return;
    }
    // 工作线程延迟读取剪贴板，避免阻塞 WM_CLIPBOARDUPDATE 或与 Excel/WPS 延迟渲染冲突
    std::thread::spawn(move || {
        let mut cb: Option<arboard::Clipboard> = None;
        let mut last = if CLIP_ENABLED.load(Ordering::SeqCst) && !should_skip_clipboard_read() {
            cb = arboard::Clipboard::new().ok();
            cb.as_mut()
                .and_then(|c| c.get_text().ok())
                .map(|t| t.trim().to_string())
                .unwrap_or_default()
        } else {
            String::new()
        };
        while let Ok(cmd) = rx.recv() {
            if CLIP_STOP.load(Ordering::SeqCst) {
                break;
            }
            match cmd {
                ClipCmd::Quit => break,
                ClipCmd::Reseed => {
                    if !CLIP_ENABLED.load(Ordering::SeqCst) {
                        continue;
                    }
                    if should_skip_clipboard_read() {
                        last.clear();
                        continue;
                    }
                    if cb.is_none() {
                        cb = arboard::Clipboard::new().ok();
                    }
                    last = cb
                        .as_mut()
                        .and_then(|c| c.get_text().ok())
                        .map(|t| t.trim().to_string())
                        .unwrap_or_default();
                }
                ClipCmd::Update(mut seq) => {
                    for _ in 0..4 {
                        std::thread::sleep(std::time::Duration::from_millis(150));
                        let mut newer = false;
                        let mut reseed = false;
                        while let Ok(next) = rx.try_recv() {
                            match next {
                                ClipCmd::Quit => return,
                                ClipCmd::Reseed => {
                                    reseed = true;
                                }
                                ClipCmd::Update(ns) => {
                                    if ns > seq {
                                        seq = ns;
                                        newer = true;
                                    }
                                }
                            }
                        }
                        if reseed || !newer || CLIP_STOP.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                    if CLIP_STOP.load(Ordering::SeqCst) {
                        break;
                    }
                    if !CLIP_ENABLED.load(Ordering::SeqCst) || should_skip_clipboard_read() {
                        continue;
                    }
                    if cb.is_none() {
                        cb = arboard::Clipboard::new().ok();
                    }
                    if let Some(c) = cb.as_mut() {
                        if let Ok(text) = c.get_text() {
                            let text = text.trim().to_string();
                            if !text.is_empty() && text != last && text.chars().count() <= 500 {
                                last = text.clone();
                                if let Some(pet) = app.get_webview_window("pet") {
                                    let _ = pet.emit("clip", serde_json::json!({ "text": text }));
                                }
                            }
                        }
                    }
                }
            }
        }
    });
    std::thread::spawn(move || {
        CLIP_STATE.with(|slot| {
            *slot.borrow_mut() = Some(ClipState { listening: false });
        });
        unsafe {
            let hmod = GetModuleHandleW(std::ptr::null());
            let cls = wide("DaZhuangClipMon");
            let title = wide("clip");
            let wc = WndClassW {
                style: 0,
                lpfn_wnd_proc: clip_wnd_proc,
                cb_cls_extra: 0,
                cb_wnd_extra: 0,
                h_instance: hmod,
                h_icon: 0,
                h_cursor: 0,
                hbr_background: 0,
                lpsz_menu_name: std::ptr::null(),
                lpsz_class_name: cls.as_ptr(),
            };
            let _ = RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                0,
                cls.as_ptr(),
                title.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                0,
                hmod,
                std::ptr::null(),
            );
            if hwnd == 0 {
                return;
            }
            CLIP_HWND.store(hwnd, Ordering::Release);
            if CLIP_ENABLED.load(Ordering::SeqCst) {
                let ok = AddClipboardFormatListener(hwnd) != 0;
                CLIP_STATE.with(|slot| {
                    if let Some(st) = slot.borrow_mut().as_mut() {
                        st.listening = ok;
                    }
                });
                if let Some(tx) = CLIP_TX.get() {
                    let _ = tx.send(ClipCmd::Reseed);
                }
            }
            let mut msg: Msg = std::mem::zeroed();
            while GetMessageW(&mut msg, 0, 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    });
}

// 系统音量：COM 对象按线程缓存，失效时重建
mod vol_com {
    use std::cell::RefCell;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    struct Vol {
        en: IMMDeviceEnumerator,
        ep: Option<IAudioEndpointVolume>,
        calls: u32,
    }

    thread_local! {
        static COM_READY: RefCell<bool> = const { RefCell::new(false) };
        static VOL: RefCell<Option<Vol>> = const { RefCell::new(None) };
    }

    fn com_init() {
        COM_READY.with(|c| {
            let mut c = c.borrow_mut();
            if !*c {
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                *c = true;
            }
        });
    }

    pub fn pct() -> Option<f64> {
        com_init();
        VOL.with(|slot| {
            let mut slot = slot.borrow_mut();
            if slot.is_none() {
                let en: IMMDeviceEnumerator =
                    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }.ok()?;
                *slot = Some(Vol { en, ep: None, calls: 0 });
            }
            let v = slot.as_mut()?;
            // 周期性丢弃缓存端点：默认输出设备切换（插耳机等）后重新取默认设备
            v.calls = v.calls.wrapping_add(1);
            if v.calls % 60 == 0 {
                v.ep = None;
            }
            if v.ep.is_none() {
                let dev = match unsafe { v.en.GetDefaultAudioEndpoint(eRender, eMultimedia) } {
                    Ok(d) => d,
                    Err(_) => {
                        *slot = None;
                        return None;
                    }
                };
                match unsafe { dev.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) } {
                    Ok(ep) => v.ep = Some(ep),
                    Err(_) => {
                        *slot = None;
                        return None;
                    }
                }
            }
            let ep = v.ep.as_ref()?;
            match unsafe { ep.GetMasterVolumeLevelScalar() } {
                Ok(s) => Some(s as f64 * 100.0),
                Err(_) => {
                    v.ep = None;
                    None
                }
            }
        })
    }
}

pub fn volume_pct() -> Option<f64> {
    vol_com::pct()
}

// 扬声器峰值监听：COM 对象按线程缓存，接口失效（换耳机/音频服务重启）时重建。
// 枚举所有活动的 eRender 端点取峰值最大者 —— 只盯默认设备时，浏览器/播放器
// 走蓝牙耳机、HDMI 声卡等非默认设备播放，电脑明明在出声桌宠却毫无反应。
mod audio {
    use std::cell::RefCell;
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{
        eRender, DEVICE_STATE, IMMDeviceCollection, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    const DEVICE_STATE_ACTIVE: u32 = 0x0000_0001;

    struct Meter {
        en: IMMDeviceEnumerator,
        coll: Option<IMMDeviceCollection>,
        meters: Vec<IAudioMeterInformation>,
        calls: u32,
    }

    thread_local! {
        static COM_READY: RefCell<bool> = const { RefCell::new(false) };
        static METER: RefCell<Option<Meter>> = const { RefCell::new(None) };
    }

    fn com_init() {
        COM_READY.with(|c| {
            let mut c = c.borrow_mut();
            if !*c {
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                *c = true;
            }
        });
    }

    /// 丢掉缓存的设备与接口，下次调用重新获取默认设备
    pub fn reset() {
        METER.with(|m| {
            *m.borrow_mut() = None;
        });
    }

    fn rebuild(m: &mut Meter) -> bool {
        let coll = match unsafe { m.en.EnumAudioEndpoints(eRender, DEVICE_STATE(DEVICE_STATE_ACTIVE)) } {
            Ok(c) => c,
            Err(_) => return false,
        };
        let count = match unsafe { coll.GetCount() } {
            Ok(n) => n,
            Err(_) => return false,
        };
        let mut meters = Vec::new();
        for i in 0..count {
            let Ok(dev) = (unsafe { coll.Item(i) }) else {
                continue;
            };
            if let Ok(mm) = unsafe { dev.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None) } {
                meters.push(mm);
            }
        }
        if meters.is_empty() {
            return false;
        }
        m.coll = Some(coll);
        m.meters = meters;
        true
    }

    pub fn peak() -> Option<f64> {
        com_init();
        METER.with(|slot| {
            let mut slot = slot.borrow_mut();
            if slot.is_none() {
                let en: IMMDeviceEnumerator =
                    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }.ok()?;
                *slot = Some(Meter { en, coll: None, meters: Vec::new(), calls: 0 });
            }
            let m = slot.as_mut()?;
            // 周期性重枚举：新插耳机而旧设备仍存活时也能检测到新设备出声
            m.calls = m.calls.wrapping_add(1);
            if m.calls % 100 == 0 {
                m.coll = None;
                m.meters.clear();
            }
            if m.meters.is_empty() && !rebuild(m) {
                // 设备列表为空（全部拔出 / 音频服务重启中）：清缓存下次重试
                *slot = None;
                return None;
            }
            let mut best = 0.0f64;
            let mut alive = 0usize;
            for meter in m.meters.iter() {
                match unsafe { meter.GetPeakValue() } {
                    Ok(p) => {
                        alive += 1;
                        if (p as f64) > best {
                            best = p as f64;
                        }
                    }
                    Err(_) => {}
                }
            }
            if alive == 0 {
                // 接口全部失效：整批重建
                m.coll = None;
                m.meters.clear();
                return None;
            }
            Some(best)
        })
    }
}

pub fn audio_peak() -> Option<f64> {
    audio::peak()
}

pub fn audio_reset() {
    audio::reset();
}

// ---------- 截图（虚拟屏幕整屏抓取，返回 BMP 字节） ----------
pub struct ScreenShot {
    pub bmp: Vec<u8>,
    pub w: i32,
    pub h: i32,
    pub x: i32,
    pub y: i32,
}

/// 光标所在显示器的物理矩形（截图工具条/弹窗居中定位用）
pub fn cursor_monitor_rect() -> Option<(i32, i32, i32, i32)> {
    let mut pt = Point::default();
    unsafe {
        if GetCursorPos(&mut pt) == 0 {
            return virtual_screen();
        }
        let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
        if hmon == 0 {
            return virtual_screen();
        }
        let mut mi = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect::default(),
            rc_work: Rect::default(),
            dw_flags: 0,
        };
        if GetMonitorInfoW(hmon, &mut mi) == 0 {
            return virtual_screen();
        }
        let m = mi.rc_monitor;
        let w = m.right - m.left;
        let h = m.bottom - m.top;
        if w <= 0 || h <= 0 {
            return virtual_screen();
        }
        Some((m.left, m.top, w, h))
    }
}

/// 虚拟屏幕（所有显示器合并）的物理矩形：特效 / 截图覆盖层用
pub fn virtual_screen() -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        if w <= 0 || h <= 0 {
            return None;
        }
        Some((x, y, w, h))
    }
}

pub fn capture_screen() -> Option<ScreenShot> {    unsafe {
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        if w <= 0 || h <= 0 {
            return None;
        }
        let hdc = GetDC(0);
        if hdc == 0 {
            return None;
        }
        let mem = CreateCompatibleDC(hdc);
        let bmp = CreateCompatibleBitmap(hdc, w, h);
        if mem == 0 || bmp == 0 {
            if bmp != 0 {
                DeleteObject(bmp);
            }
            if mem != 0 {
                DeleteDC(mem);
            }
            ReleaseDC(0, hdc);
            return None;
        }
        // 像素缓冲大小先做溢出/上限检查，避免大虚拟屏乘法溢出或 OOM panic
        let byte_len = match (w as usize)
            .checked_mul(h as usize)
            .and_then(|n| n.checked_mul(4))
        {
            Some(n) if n <= 512 * 1024 * 1024 => n,
            _ => {
                DeleteObject(bmp);
                DeleteDC(mem);
                ReleaseDC(0, hdc);
                return None;
            }
        };
        // 单块缓冲同时容纳 54 字节 BMP 头 + 像素区，避免 2× 内存峰值与无保护分配
        let total_len = match byte_len.checked_add(54) {
            Some(n) => n,
            None => {
                DeleteObject(bmp);
                DeleteDC(mem);
                ReleaseDC(0, hdc);
                return None;
            }
        };
        let mut out: Vec<u8> = Vec::new();
        if out.try_reserve_exact(total_len).is_err() {
            DeleteObject(bmp);
            DeleteDC(mem);
            ReleaseDC(0, hdc);
            return None;
        }
        out.resize(total_len, 0);
        let old = SelectObject(mem, bmp);
        // CAPTUREBLT 才能抓到 layered/透明窗口
        let ok = BitBlt(mem, 0, 0, w, h, hdc, x, y, SRCCOPY | CAPTUREBLT);
        let mut bi = BitmapInfo {
            header: BitmapInfoHeader {
                bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                bi_width: w,
                bi_height: -h,
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: 0,
                bi_size_image: u32::try_from(byte_len).unwrap_or(0),
                bi_x_pels_per_meter: 0,
                bi_y_pels_per_meter: 0,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            colors: [0; 3],
        };
        let lines = if ok != 0 {
            GetDIBits(mem, bmp, 0, h as u32, out[54..].as_mut_ptr(), &mut bi, DIB_RGB_COLORS)
        } else {
            0
        };
        SelectObject(mem, old);
        DeleteObject(bmp);
        DeleteDC(mem);
        ReleaseDC(0, hdc);
        if lines != h {
            // 部分行成功也算失败，避免半张截图
            return None;
        }
        // 抹平 CAPTUREBLT 可能带出的半透明桌面窗 Alpha，保证截图 100% 不透明
        for px in out[54..].chunks_exact_mut(4) {
            px[3] = 255;
        }
        let hd = &bi.header;
        out[0..2].copy_from_slice(b"BM");
        out[2..6].copy_from_slice(&(total_len as u32).to_le_bytes());
        out[6..10].copy_from_slice(&0u32.to_le_bytes());
        out[10..14].copy_from_slice(&54u32.to_le_bytes());
        out[14..18].copy_from_slice(&hd.bi_size.to_le_bytes());
        out[18..22].copy_from_slice(&hd.bi_width.to_le_bytes());
        out[22..26].copy_from_slice(&hd.bi_height.to_le_bytes());
        out[26..28].copy_from_slice(&hd.bi_planes.to_le_bytes());
        out[28..30].copy_from_slice(&hd.bi_bit_count.to_le_bytes());
        out[30..34].copy_from_slice(&hd.bi_compression.to_le_bytes());
        out[34..38].copy_from_slice(&hd.bi_size_image.to_le_bytes());
        out[38..42].copy_from_slice(&hd.bi_x_pels_per_meter.to_le_bytes());
        out[42..46].copy_from_slice(&hd.bi_y_pels_per_meter.to_le_bytes());
        out[46..50].copy_from_slice(&hd.bi_clr_used.to_le_bytes());
        out[50..54].copy_from_slice(&hd.bi_clr_important.to_le_bytes());
        Some(ScreenShot { bmp: out, w, h, x, y })
    }
}

// ---------- 桌面右键菜单「召唤大壮」（进程内注册表 API，避免每次派生 6 次 reg.exe） ----------
const HKEY_CURRENT_USER: isize = -0x7FFF_FFFF; // 0x80000001 as isize
const KEY_WRITE: u32 = 0x0002_0006;
const REG_SZ: u32 = 1;

fn reg_set_default_sz(sub_key: &str, value: &str) -> bool {
    let sub_w = wide(sub_key);
    let val_w = wide(value);
    let mut hkey: isize = 0;
    unsafe {
        if RegCreateKeyExW(
            HKEY_CURRENT_USER,
            sub_w.as_ptr(),
            0,
            std::ptr::null(),
            0,
            KEY_WRITE,
            std::ptr::null(),
            &mut hkey,
            std::ptr::null_mut(),
        ) != 0
            || hkey == 0
        {
            return false;
        }
        let cb = (val_w.len() * 2) as u32;
        let rc = RegSetValueExW(
            hkey,
            std::ptr::null(),
            0,
            REG_SZ,
            val_w.as_ptr() as *const u8,
            cb,
        );
        let _ = RegCloseKey(hkey);
        rc == 0
    }
}

pub fn set_summon_menu(exe: &str, on: bool) -> Result<(), String> {
    let roots = [
        "Software\\Classes\\*\\shell\\DaZhuangSummon",
        "Software\\Classes\\Directory\\shell\\DaZhuangSummon",
        "Software\\Classes\\Directory\\Background\\shell\\DaZhuangSummon",
    ];
    let mut ok = true;
    for r in roots {
        if on {
            ok &= reg_set_default_sz(r, "召唤大壮");
            let cmd_key = format!("{}\\command", r);
            // 文件夹背景/桌面空白处 %1 为空，必须用 %V 表示当前文件夹
            let placeholder = if r.contains("Background") { "%V" } else { "%1" };
            let val = format!("\"{}\" --summon \"{}\"", exe, placeholder);
            ok &= reg_set_default_sz(&cmd_key, &val);
        } else {
            let sub_w = wide(r);
            unsafe {
                let _ = RegDeleteTreeW(HKEY_CURRENT_USER, sub_w.as_ptr());
            }
        }
    }
    unsafe {
        // SHCNE_ASSOCCHANGED (0x08000000), SHCNF_IDLIST (0)
        SHChangeNotify(0x0800_0000, 0, std::ptr::null(), std::ptr::null());
    }
    if on && !ok {
        return Err("写入注册表失败".to_string());
    }
    Ok(())
}

/// 解析 Windows 已知目录（支持桌面/图片目录重定向到非 C 盘）
pub fn known_folder_path(kind: &str) -> Option<PathBuf> {
    const FOLDERID_DESKTOP: Guid = Guid {
        data1: 0xB4BF_CC3A,
        data2: 0xDB2C,
        data3: 0x424C,
        data4: [0xB0, 0x29, 0x7F, 0xE9, 0x9A, 0x87, 0xC6, 0x41],
    };
    const FOLDERID_PICTURES: Guid = Guid {
        data1: 0x33E2_8130,
        data2: 0x4E1E,
        data3: 0x4676,
        data4: [0x83, 0x5A, 0x98, 0x39, 0x5C, 0x3B, 0xC3, 0xBB],
    };
    let guid = match kind {
        "desktop" => &FOLDERID_DESKTOP,
        "pictures" => &FOLDERID_PICTURES,
        _ => return None,
    };
    let mut ptr: *mut u16 = std::ptr::null_mut();
    let hr = unsafe { SHGetKnownFolderPath(guid, 0, 0, &mut ptr) };
    if hr >= 0 && !ptr.is_null() {
        let mut len = 0usize;
        unsafe {
            while *ptr.add(len) != 0 && len < 32768 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            let s = String::from_utf16_lossy(slice);
            CoTaskMemFree(ptr.cast());
            if !s.is_empty() {
                return Some(PathBuf::from(s));
            }
        }
    } else if !ptr.is_null() {
        unsafe { CoTaskMemFree(ptr.cast()); }
    }
    None
}

/// 本地时间戳 YYYYMMDD_HHMMSS（截图文件名用，不再硬编码 UTC+8）
pub fn local_timestamp() -> Option<String> {
    #[repr(C)]
    #[derive(Default)]
    struct SystemTimeW {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        millis: u16,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(st: *mut SystemTimeW);
    }
    let mut st = SystemTimeW::default();
    unsafe { GetLocalTime(&mut st) };
    if st.year == 0 {
        return None;
    }
    Some(format!(
        "{:04}{:02}{:02}_{:02}{:02}{:02}",
        st.year, st.month, st.day, st.hour, st.minute, st.second
    ))
}

// ---------- WebView2 运行库自检 / 自动安装 ----------

const MB_OK: u32 = 0x0;
const MB_YESNO: u32 = 0x4;
const MB_ICONERROR: u32 = 0x10;
const MB_ICONWARNING: u32 = 0x30;
const IDYES: i32 = 6;

const WEBVIEW2_URL: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";

fn msg_box(text: &str, title: &str, flags: u32) -> i32 {
    let t = wide(text);
    let c = wide(title);
    unsafe { MessageBoxW(0, t.as_ptr(), c.as_ptr(), flags) }
}

/// 精简版系统 / 关掉 Edge 的电脑没有 WebView2 运行库，Tauri 会直接弹英文报错，
/// 这里先给中文说明，并支持一键下载安装，装好后自动继续启动
pub fn ensure_webview2() {
    if tauri::webview_version().is_ok() {
        return;
    }
    let ans = msg_box(
        "这台电脑缺少 WebView2 运行库（Windows 自带的网页内核），大壮需要它才能显示。\n\n\
         【是】现在自动下载安装（约 2 MB，需要联网，约 1 分钟）\n\
         【否】打开官方下载页面，手动安装后再打开大壮",
        "大壮 · 缺少 WebView2 运行库",
        MB_YESNO | MB_ICONWARNING,
    );
    if ans != IDYES {
        open_url(WEBVIEW2_URL);
        std::process::exit(0);
    }
    if install_webview2() && tauri::webview_version().is_ok() {
        return;
    }
    msg_box(
        "自动安装没有完成（可能没联网、被安全软件拦截，或取消了管理员授权）。\n\n\
         请手动下载安装后重新打开大壮：\nhttps://developer.microsoft.com/microsoft-edge/webview2/",
        "大壮 · 安装失败",
        MB_OK | MB_ICONERROR,
    );
    std::process::exit(0);
}

fn open_url(url: &str) {
    let _ = shell_open(url);
}

/// 下载微软官方 Evergreen 引导程序（约 2MB）并运行它的安装界面
fn install_webview2() -> bool {
    let url = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
    let path = std::env::temp_dir().join("MicrosoftEdgeWebview2Setup.exe");
    let resp = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .and_then(|c| c.get(url).send())
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.bytes());
    let bytes = match resp {
        Ok(b) if b.len() > 100_000 => b,
        _ => return false,
    };
    if std::fs::write(&path, &bytes).is_err() {
        return false;
    }
    let st = std::process::Command::new(&path).arg("/install").status();
    let _ = std::fs::remove_file(&path);
    matches!(st, Ok(s) if s.success())
}
