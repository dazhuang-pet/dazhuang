<div align="center">
  <img src="scripts/icon.png" alt="DeskBoy 大壮桌宠图标" width="112" />
  <h1>DeskBoy · 大壮桌宠</h1>
  <p><strong>基于 <code>dazhuang-pet/dazhuang</code> 的协作开发仓库</strong></p>
  <p>
    <a href="https://github.com/LOWERTOP/DeskBoy/releases/latest"><img src="https://img.shields.io/badge/Dev%20Release-v2.3.0--5--Dev.34-7c3aed?style=flat-square" alt="Dev Release v2.3.0-5-Dev.34" /></a>
    <a href="https://github.com/dazhuang-pet/dazhuang"><img src="https://img.shields.io/badge/Upstream-dazhuang--pet%2Fdazhuang-2563eb?style=flat-square" alt="Upstream dazhuang-pet/dazhuang" /></a>
    <img src="https://img.shields.io/badge/Framework-Tauri%202%20%2B%20Rust-f59e0b?style=flat-square" alt="Tauri 2 + Rust" />
    <img src="https://img.shields.io/badge/CI-Windows%20%7C%20Android%20(macOS%20%E8%A7%81%E6%AD%A3%E5%BC%8F%E7%89%88)-10b981?style=flat-square" alt="CI Platforms" />
    <img src="https://img.shields.io/badge/Config-pet.ini-64748b?style=flat-square" alt="单文件配置 pet.ini" />
  </p>
  <p>
    <a href="#仓库定位与分支说明">仓库定位与分支</a> ·
    <a href="#角色与全量图鉴">角色与图鉴</a> ·
    <a href="#核心特性">核心特性</a> ·
    <a href="#交互操作一览">操作指南</a> ·
    <a href="#下载与测试版更新">下载与更新</a> ·
    <a href="#本地开发与构建">开发构建</a> ·
    <a href="#配置文件与目录结构">配置与结构</a> ·
    <a href="#项目归属与协作">归属与协作</a>
  </p>
</div>

---

## 仓库定位与分支说明

> [!IMPORTANT]
> **请勿与官方源仓库混淆**：本仓库为协作维护的 **社区协作开发仓库**，也是客户端内「设置 → 检查测试版更新」功能的更新源。如需下载官方稳定正式版或 macOS 通用安装包，请前往官方源仓库 [`dazhuang-pet/dazhuang`](https://github.com/dazhuang-pet/dazhuang)。

| 项目维度 | 本仓库（`LOWERTOP/DeskBoy`） | 官方源仓库（`dazhuang-pet/dazhuang`） |
| --- | --- | --- |
| **仓库定位** | 社区协作开发与测试版（`*-Dev.*`）发布 | 原项目官方主仓库，负责稳定正式版发布与三端归档 |
| **默认分支职责** | **`main`**：日常开发、打标发布 `Dev` 测试包、维护文档 | **`main`**：官方主线代码与正式发行版本 |
| **PR / 上游推送分支** | **`Develop`**：专用上游同步分支，保留源仓库基线与 `release/` 归档包；**未来所有向上游源仓库的推送与 PR 均统一由 `Develop` 分支完成** | 接收来自 `LOWERTOP:Develop` 的功能整合 PR |
| **应用内更新通道** | 「检查测试版更新」固定拉取本仓库最新 Release | 「检查更新」默认读取官方正式版更新清单 |

---

## 角色与全量图鉴

**大壮**是一个坐在任务栏上边缘或前台窗口标题栏上的透明桌面伙伴：会陪你敲键盘冒泡、检测扬声器音乐戴耳机摇晃、在实体像素悬停时害羞泛红、被拎起时 360° 摆动并在甩手后落地翻滚，还会定时举牌提醒与投掷飞袜。同时支持同屏多只大壮（1~6 只）、径向圆环菜单、贴边偷看、全局截图及完整自定义角色编辑。

### 造型与服装（9 套完整 WebP 服装）

可在「设置 → 外观」无缝热切换，切换时保持体型大小、落座坐标与当前动作不变；缺失资源自动回退默认皮肤：

<table>
<tr>
<td align="center" width="33%"><img src="src/assets/standard/black_socks/e444b9ae.webp" width="135" alt="正装 · 黑袜"><br><strong>正装 · 黑袜</strong><br><sub>白衬衫 + 西装领带 + 黑袜</sub></td>
<td align="center" width="33%"><img src="src/assets/standard/white_socks/e444b9ae.webp" width="135" alt="正装 · 白袜"><br><strong>正装 · 白袜</strong><br><sub>白衬衫 + 西装领带 + 白袜</sub></td>
<td align="center" width="33%"><img src="src/assets/vest/black_socks/e444b9ae.webp" width="135" alt="背心 · 黑袜"><br><strong>背心 · 黑袜</strong><br><sub>休闲背心 + 黑袜</sub></td>
</tr>
<tr>
<td align="center" width="33%"><img src="src/assets/vest/white_socks/e444b9ae.webp" width="135" alt="背心 · 白袜"><br><strong>背心 · 白袜</strong><br><sub>休闲背心 + 白袜</sub></td>
<td align="center" width="33%"><img src="src/assets/summer/P_black_socks/e444b9ae.webp" width="135" alt="短裤 · 黑袜"><br><strong>短裤 · 黑袜</strong><br><sub>黑色短裤 + 黑袜</sub></td>
<td align="center" width="33%"><img src="src/assets/summer/P_white_socks/e444b9ae.webp" width="135" alt="短裤 · 白袜"><br><strong>短裤 · 白袜</strong><br><sub>黑色短裤 + 白袜</sub></td>
</tr>
<tr>
<td align="center" width="33%"><img src="src/assets/summer/S_black_inner/e444b9ae.webp" width="135" alt="白袜 · 黑内"><br><strong>白袜 · 黑内</strong><br><sub>黑色内裤 + 白袜</sub></td>
<td align="center" width="33%"><img src="src/assets/summer/S_white_inner/e444b9ae.webp" width="135" alt="白袜 · 白内"><br><strong>白袜 · 白内</strong><br><sub>白色内裤 + 白袜</sub></td>
<td align="center" width="33%"><img src="src/assets/summer/S_barefoot/e444b9ae.webp" width="135" alt="白内 · 光脚"><br><strong>白内 · 光脚</strong><br><sub>白色内裤 + 露趾光脚</sub></td>
</tr>
</table>

### 动作与互动图鉴（27 类动作 / 33 帧精调姿态）

<table>
<tr>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/e444b9ae.webp" width="110" alt="张望"><br><strong>张望</strong><br><sub>东张西望的日常待机</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/e1abd8e0.webp" width="110" alt="犯困托腮"><br><strong>犯困托腮</strong><br><sub>陪你熬夜时的困倦神态</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/090bc39e.webp" width="110" alt="睡着"><br><strong>睡着</strong><br><sub>放松下来直接打瞌睡</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/37f477e0.webp" width="110" alt="玩手机"><br><strong>玩手机</strong><br><sub>摸鱼时低头滑手机</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/1664efa8.webp" width="110" alt="刺眼"><br><strong>刺眼</strong><br><sub>被亮光晃到抬手遮挡</sub></td>
</tr>
<tr>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/e5af3c2c.webp" width="110" alt="发呆"><br><strong>发呆</strong><br><sub>放空脑袋的呆滞表情</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/09f322d8.webp" width="110" alt="惊讶"><br><strong>惊讶</strong><br><sub>突然被吓到的一脸惊愕</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/c0613087.webp" width="110" alt="伸懒腰"><br><strong>伸懒腰</strong><br><sub>舒展全身的拉伸动作</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/260bbadc.webp" width="110" alt="打哈欠"><br><strong>打哈欠</strong><br><sub>困意上来张大嘴</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/51eae148.webp" width="110" alt="开心大笑 A"><br><strong>开心大笑 A</strong><br><sub>心情超好的放松姿态</sub></td>
</tr>
<tr>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/d92d4e0e.webp" width="110" alt="开心大笑 B"><br><strong>开心大笑 B</strong><br><sub>另一版大笑姿态</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/huglegs.webp" width="110" alt="委屈抱腿"><br><strong>委屈抱腿</strong><br><sub>抱膝轻轻晃动的委屈待机</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/sniff.webp" width="110" alt="闻袜委屈"><br><strong>闻袜委屈</strong><br><sub>低头闻袜的委屈姿态</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/sitgrieve.webp" width="110" alt="委屈静坐"><br><strong>委屈静坐</strong><br><sub>乖乖坐好的委屈表情</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/scratch.webp" width="110" alt="挠头委屈"><br><strong>挠头委屈</strong><br><sub>抬手挠头的小委屈</sub></td>
</tr>
<tr>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/footup.webp" width="110" alt="抬脚委屈"><br><strong>抬脚委屈</strong><br><sub>翘起小脚的委屈神态</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/liechin.webp" width="110" alt="侧卧托腮"><br><strong>侧卧托腮</strong><br><sub>趴卧单手托腮休息</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/liehead.webp" width="110" alt="侧卧撑头"><br><strong>侧卧撑头</strong><br><sub>侧躺单手撑头放松</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/lieknee.webp" width="110" alt="侧卧扶膝"><br><strong>侧卧扶膝</strong><br><sub>侧卧曲膝抬腿闲适姿势</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/typing.webp" width="110" alt="敲键盘"><br><strong>敲键盘</strong><br><sub>跟随每次按键敲击冒泡</sub></td>
</tr>
<tr>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/shy.webp" width="110" alt="害羞挠头"><br><strong>害羞挠头</strong><br><sub>悬停 2 秒触发腮红害羞</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/sign.webp" width="110" alt="举牌提醒"><br><strong>举牌提醒</strong><br><sub>定时提醒 / 每日闹钟举牌展示</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/hp1.webp" width="110" alt="戴耳机听歌 ①"><br><strong>戴耳机听歌 ①</strong><br><sub>扬声器出声自动戴上耳机</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/hp2.webp" width="110" alt="戴耳机听歌 ②"><br><strong>戴耳机听歌 ②</strong><br><sub>摇头晃脑循环帧</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/hp3.webp" width="110" alt="戴耳机听歌 ③"><br><strong>戴耳机听歌 ③</strong><br><sub>循环帧，周围飘音符粒子</sub></td>
</tr>
<tr>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/sock1.webp" width="110" alt="扔袜子 ①"><br><strong>扔袜子 ①</strong><br><sub>提醒超时，抬手准备脱袜</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/sock2.webp" width="110" alt="扔袜子 ②"><br><strong>扔袜子 ②</strong><br><sub>蓄力后摆姿势</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/sock3.webp" width="110" alt="扔袜子 ③"><br><strong>扔袜子 ③</strong><br><sub>准备抛掷瞬间</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/sock4.webp" width="110" alt="扔袜子 ④"><br><strong>扔袜子 ④</strong><br><sub>依鼠标方位镜像甩出袜子</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/sock5.webp" width="110" alt="扔袜子 ⑤"><br><strong>扔袜子 ⑤</strong><br><sub>命中光标后显示星爆反馈</sub></td>
</tr>
<tr>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/struggle.webp" width="110" alt="被拎起挣扎"><br><strong>被拎起挣扎</strong><br><sub>拖拽后围绕抓点 360° 摇摆</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/fall.webp" width="110" alt="松手飞出"><br><strong>松手飞出</strong><br><sub>脱手瞬间进入抛飞轨迹</sub></td>
<td align="center" width="20%"><img src="src/assets/standard/black_socks/tumble.webp" width="110" alt="落地翻滚"><br><strong>落地翻滚</strong><br><sub>落地弹跳翻滚后稳稳落座</sub></td>
<td align="center" width="20%"></td>
<td align="center" width="20%"></td>
</tr>
</table>

---

## 核心特性

### 桌面物理与精准像素点击
- **可见像素级命中与真实点击穿透**：采用 `144×216` 严格不透明像素掩膜（`alpha > 96`，桌面端点击入口二次 O(1) 像素核对）并即时刷新 Windows 窗口扩展样式，透明背景完全穿透不遮挡背后窗口操作。
- **延迟抓起与 360° 阻尼单摆**：左键点击不立即触发抓起动画，仅在移动超过拖动阈值后才进入拎起状态（彻底消除与长按圆环菜单的冲突）；以各皮肤精确抓点为圆心作 360° 无限旋转阻尼摆动，松手抛出弹跳翻滚后按统一臀部锚点稳稳落座。
- **窗口吸附、防遮挡与多宠互动**：自动吸附前台窗口标题栏、任务栏防遮挡、事件驱动全屏强制置顶、多屏高 DPI 物理坐标适配，支持屏边偷看、新建文件夹围观与同屏 **1~6 只** 大壮碰撞互动。

### 陪伴互动与提醒
- **全局键盘敲击联动**：支持主键盘、小键盘、功能键及中文 IME `VK_PROCESSKEY` 扫描码反解，按键气泡动态防溢出；隐藏桌宠或关闭键盘互动时自动卸载 `WH_KEYBOARD_LL` 底层钩子，保障游戏输入零延迟。
- **扬声器听歌与音量提示**：基于 Core Audio `IAudioMeterInformation` 峰值检测（不采集音频内容），连续出声自动戴耳机摇摆并飘出音符；系统主音量调节同步触发举牌提示。
- **定时提醒与剪贴板联动**：支持一次性与每日定时举牌，超时后朝光标双帧镜像抛掷飞袜并触发星爆反馈（双击即可取消）；剪贴板监听器异步防抖并智能跳过 Excel/WPS 表格与文件句柄防卡顿，复制文字后点角色可一键新建提醒。

### 快捷工具与安全收敛
- **长按径向圆环菜单（默认关闭）**：自定义常用文件、文件夹或网页扇区，按住角色 0.35 秒呼出，拖到扇区或中心设置按钮松手即可打开。
- **全局截图与纯互动召唤**：全局截图默认关闭（开启后支持自定义快捷键框选、标注、复制与保存）；桌面右键「召唤大壮」仅触发「纸飞机扔飞啦」纯动画互动，绝不删除任何真实文件。
- **设置面板与预览体验**：设置面板仅点击关闭按钮关闭（避免切窗失焦误关）；「动作」列表悬停 600ms 持续循环预览当前动作并暂停后台自动切换，支持洗牌袋公平轮播。

### 角色助手（Calibrator）与自定义角色
- **原装热保存与自定义角色包**：支持直接编辑原装大壮（可一键还原默认）及导入导出本地目录、`.zip`、`.deskboy` 角色包，角色助手复用原生角色导入；变体设定相互隔离，支持「导出全部变体」ZIP 打包。
- **可视化编辑全套能力**：支持右上角深色/浅色主题切换、视图弹出菜单内随时切换编辑区画布底图（跟随主题/透明棋盘/纯色对比）、蓝色虚线「桌面界限示意」与锚点横向实线下方「任务栏位置示意」双标尺；内置可拖动旋转与缩放的 OBB 眨眼/微动选区、画布直接点选对象、以光标为中心滚轮缩放及全景滚动、`Ctrl+Z / Ctrl+Y` 全程撤销重做、EDT 智能去底抠图与笔刷修边、GIF/WebP 拆帧、当前帧替换/多帧导入/删除/导出 PNG；替换高清大图时自动等比继承原有视觉身高、落座锚点、抓点与特效基准。

### 素材、眨眼与显示尺寸
- **统一显示尺寸标尺**：大小以 10 ~ 150 的绝对显示尺寸计（默认 35，每单位 4 逻辑像素），以角色清单冻结的参考有效高度（canvas.effectiveH）为尺，与素材分辨率和透明留白解耦；调整默认待机动作的显示尺寸会同步改变桌宠大小。有效宽度上限 768px，最小渲染高度保底。
- **多帧素材**：支持多帧 WebP、GIF、APNG 导入与播放，预览可缩放；导入、抠图与导出全链路统一 WebP 压缩，素材规范化为 768px 代理并重投影坐标。
- **多眼异步眨眼与微动**：多组眼睛独立异步眨眼，眼组绑定同步；微动变形流畅，选区可旋转缩放。
- **截图**：框选后选区始终可缩放、平移，支持标注、复制与保存。

### Windows 性能、网络代理与更新体验
- **内存与流畅度优化**：辅助窗口按需懒加载并在关闭/闲置后销毁释放 WebView2 内存；多帧 `hitMaskCache` 消除周期性 GPU 回读；闲置自适应 30fps 渲染；精细化 `SetWinEventHook` 与 Release LTO 编译优化，降低视频播放与日常办公占用。
- **网络代理与更新机制**：桌面端（`reqwest` `system-proxy` + `socks`）与 Android 同步支持「跟随系统代理（默认）/ 直连 / 自定义 HTTP·HTTPS·SOCKS5」；支持单实例唤回、无黑框自复制更新助手被动覆盖安装与 NSIS 静默强杀旧进程，安装包下载支持断点续传并强制校验 SHA256。

---

## 交互操作一览

| 操作方式 | 效果说明 |
| --- | --- |
| **左键点击 / 按住拖动** | 直接点击不误切抓起动画；拖动移动超过阈值时进入拎起摆动（支持 360° 旋转），松手可吸附窗口或快速甩出落地翻滚 |
| **鼠标右键** | 打开设置面板（外观 / 动作 / 提醒 / 圆环 / 设置 / 帮助，默认打开外观），可在设置中关闭 |
| **长按角色 0.35 秒** | 呼出径向圆环菜单（默认关闭），拖到扇区或中心设置按钮松手打开 |
| **鼠标悬停 2 秒** | 在不透明像素上悬停触发害羞泛红与挠头动作 |
| **双击角色** | 立即关闭当前正在展示的举牌 / 飞袜提醒 |
| **`Ctrl + 鼠标滚轮`** | 以当前落座锚点为中心缩放显示尺寸（5 ~ 150，默认 20；有效宽度上限 768px） |
| **动作项悬停 0.6 秒** | 在「设置 → 动作」停留时持续循环预览该动作，移开恢复 |
| **复制文本后点击角色** | 剪贴板有效期内一键带入文本跳转「新建提醒」 |
| **全局快捷键** | `Ctrl+Alt+H`（可自定义）显示 / 隐藏；`Ctrl+Alt+S`（截图开启后生效）全局截图 |
| **系统托盘 / 右键菜单** | 托盘可「打开设置 / 叫回大壮 / 退出程序」；桌面右键「召唤大壮」可触发纸飞机趣味互动 |

---

## 下载与测试版更新

### DeskBoy 测试版（本仓库）
推送 `v*-Dev.*` 标签后，GitHub Actions 自动构建并发布到 [**LOWERTOP/DeskBoy Releases**](https://github.com/LOWERTOP/DeskBoy/releases/latest)：

- **Windows 桌面端**：
  - **`DaZhuang.exe`** — 绿色单文件版（`pet.ini` 优先存于同目录，只读时自动回退 `%APPDATA%\DaZhuang\pet.ini`）
  - **`DaZhuang-Portable.zip`** — 绿色便携压缩包
  - **`DaZhuang-Setup.exe`** — NSIS 安装程序（向导自动匹配系统语言，推荐用于应用内覆盖更新）
  - **`DaZhuang_*.msi`** — Windows MSI 安装包
- **Android 悬浮窗版**：正式 Release 只发 Windows 三件；Android 代码保留，仅通过手动构建自测（悬浮窗运行，支持拖拽抛飞、换肤、自定义角色/皮肤 ZIP 导入导出等），不随标签发布 APK
- **应用内获取测试版**：打开「设置 → 检查测试版更新」后点击「检查更新」，即可自动检测本仓库最新测试版并经 SHA256 校验后启动安装（支持 GitHub CDN 回退与自定义代理）。

### 官方正式版与 macOS 通用包
- 本仓库 `*-Dev*` 测试标签默认跳过 macOS CI 构建；**macOS 通用二进制（`DaZhuang_*.dmg`）与官方稳定正式版**请前往源仓库 [**dazhuang-pet/dazhuang Releases**](https://github.com/dazhuang-pet/dazhuang/releases/latest) 获取。
- macOS 首次启动未公证包可在 Finder 右键 →「打开」或执行 `xattr -dr com.apple.quarantine /Applications/DaZhuang.app`；使用窗口吸附需在「隐私与安全性 → 辅助功能」勾选 `DaZhuang`。

### 平台能力差异

| 能力 | Windows | macOS（见官方正式版） | Android |
| --- | --- | --- | --- |
| 跟随前台窗口 / 全屏强制置顶 | ✅ | ✅（需辅助功能权限） | ❌ |
| 全局键盘敲击与 IME 互动 | ✅ | ❌ | ❌ |
| 扬声器听歌峰值检测 | ✅ | ❌ | ❌ |
| 系统音量变化提示 | ✅ | ✅ | ❌ |
| 动作 / 360° 拖拽 / 缩放 / 9 套换肤 / 提醒 | ✅ | ✅ | ✅（悬浮窗） |
| 圆环菜单 / 贴边偷看 / 多只大壮 / 截图 / 角色助手 | ✅ | ✅（部分视系统能力） | ⚠️ 支持角色/皮肤 ZIP 导入导出与动作删除（移动端隐藏圆环菜单与角色助手） |
| 网络代理设置与在线更新 | ✅ | ✅ | ✅ |

---

## 本地开发与构建

### 环境要求
- Node.js 20+
- Rust 稳定版工具链
- Windows：Visual Studio C++ 生成工具 + WebView2 运行时
- macOS：Xcode 命令行工具
- Android：可运行 `scripts/setup_android.ps1` 自动配置本地 JDK 17 / Android SDK / Gradle

### 常用命令

```bash
npm install
npm run dev                        # 启动 Tauri 桌面开发调试
npm run build                      # 构建本平台发行包
npm test                           # 运行前端回归测试
```

### 各平台打包脚本
- **Windows**：`powershell -ExecutionPolicy Bypass -File scripts\build_windows.ps1`
- **Android**：`scripts\sync_android_assets.ps1` 同步资源后执行 `scripts\build_android.ps1`（加 `-Release` 与签名环境变量出发行版 APK）
- **macOS**：`bash scripts/macos/setup_macos.sh` 后执行 `bash scripts/macos/build_macos.sh universal`
- **发版一致性守护**：Tag 构建会自动校验 `Cargo.toml`、`tauri.conf.json`、`package.json`、`src/js/character.js`、`PetBridge.kt`、`android/app/build.gradle.kts`（含递增 `versionCode`）版本号完全一致。

---

## 配置文件与目录结构

所有配置、统计与提醒保存在单个 `pet.ini`（保存采用原子写入并保留未知自定义键）：

```ini
[pet]
ver = 8
character = dazhuang
skin = std_black       ; std_black / std_white / vest_black / vest_white / summer_black_socks / summer_white_socks / summer_black_inner / summer_white_inner / summer_barefoot
size = 20              ; 显示尺寸 5 ~ 150（默认 20，每单位 4 逻辑像素）
scale = 0.300          ; 内部缩放比例（与 size 同步）
follow = 0             ; 吸附前台窗口标题栏
taskbar_guard = 1      ; 防止被任务栏遮挡
pin_topmost = 1        ; 全屏置顶（默认开启）
snap_edge = 0          ; 屏幕贴边偷看
peek_folder = 0        ; 桌面新建文件夹围观
ring_menu = 0          ; 长按圆环菜单（默认关闭）
shot_enabled = 0       ; 全局截图开关（默认关闭）
shot_key = Ctrl+Alt+S  ; 全局截图快捷键
summon_menu = 0        ; 桌面右键「召唤大壮」纸飞机互动
instances = 0          ; 额外同伴数量（0~5，总计 1~6 只）
hide_key = Ctrl+Alt+H  ; 全局显示 / 隐藏快捷键
proxy_mode = system    ; system（跟随系统）/ direct（直连）/ custom（自定义）
proxy_url =            ; 自定义代理地址（http://、https:// 或 socks5://）
beta_update = 0        ; 检查 LOWERTOP/DeskBoy 测试版更新
autostart = 1          ; 开机自启（默认开启）

[stat]
touch = 0              ; 摸头次数
keys = 0               ; 敲键次数
secs = 0.0             ; 今日陪伴时长
total = 0.0            ; 累计陪伴时长
```

```text
DeskBoy/
├── src/                      # 前端界面、动作引擎与角色助手
│   ├── pet.html / panel.html / calibrator.html / fx.html / shot.html / sock.html
│   ├── assets/               # 9 套服装素材（standard / vest / summer，无损 WebP）
│   ├── css/                  # 桌宠、设置面板、角色助手、截图与特效样式
│   └── js/                   # config / engine / petmain / panel / bridge / character
│                             # calibrator / matting / anim_decoder / eyes / sock / fx / shot
├── src-tauri/                # Tauri 2 Rust 后端
│   ├── capabilities/         # 细粒度窗口权限（pet / panel / calibrator / auxiliary）
│   ├── src/                  # lib.rs / win.rs / mac.rs / config.rs / characters.rs / updater.rs
│   └── windows/hooks.nsh     # NSIS 安装 / 卸载强杀旧进程钩子
├── android/                  # Android 悬浮窗工程（Kotlin + WebView）
├── scripts/                  # 构建脚本与 test_seat_toggle.mjs 回归测试
├── server/                   # 更新清单生成脚本 publish.py
└── release/                  # 发布归档产物
```

---

## 项目归属与协作

- **官方原项目**：[`dazhuang-pet/dazhuang`](https://github.com/dazhuang-pet/dazhuang)
- **本开发仓库**：[`LOWERTOP/DeskBoy`](https://github.com/LOWERTOP/DeskBoy)（由协作作者 **[LOWERTOP](https://github.com/LOWERTOP)** 维护）
- **协同开发流程**：开发与发版测试在本仓库 `main` 分支进行；向上游回馈代码与发起 PR 时，统一经由 `Develop` 分支同步与推送。
