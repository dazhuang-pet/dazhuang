# DeskBoy (大壮) 架构文档

## 1. 整体分层架构

DeskBoy 采用 **「原生零构建 ES Modules 前端 + Tauri v2 / Android WebView 跨平台壳」** 架构，保证 Windows、macOS、Android 三端共享同一套 `src/` 前端代码，无需打包工具即可直接运行与调试。

```
src/
├── pet.html / panel.html / calibrator.html / fx.html / sock.html / shot.html
├── css/                         # 窗口级样式表
├── assets/                      # 内置「大壮」多变体动作素材
└── js/
    ├── shared/                  # 【跨窗口・跨平台共享纯逻辑层】（零 DOM 强耦合，可单测）
    │   ├── math.js              # clamp/ease/normDeg/颜色转换/参考画布归一化 (normalizeRefCanvas)
    │   ├── micro_motion.js      # 微动变形唯一实现（pinEnv 边界严格归零余弦窗 + 双线性预乘采样）
    │   ├── zip.js               # 零依赖 ZIP 解压（STORE/DEFLATE，路径遍历与容量安全防护）
    │   └── modal.js             # 统一 HTML <dialog> 弹窗与 XSS 转义（兼容 WebView2/WKWebView/Android）
    │
    ├── bridge.js                # 【跨平台抽象层】统一封装 Tauri IPC / Android PetBridge / Web 回退
    ├── config.js                # INI 配置序列化、默认参数、内置姿势/眼位/微动表
    ├── character.js             # 角色清单 Schema 规范化、资源 URL 解析与 CharacterRegistry
    ├── anim_decoder.js          # GIF / WebP / APNG 多帧解码
    ├── eyes.js                  # 眨眼闭眼合成与眼区检测
    ├── matting.js               # 抠图、自动适配、PNG/ZIP 编码
    │
    ├── engine/                  # 【渲染与动画引擎域】（src/js/engine.js 为兼容导出入口）
    │   ├── engine.js            # 核心状态机、帧调度、脏重绘判定、主画布合成、点击穿透掩码
    │   ├── micro_motion.js      # 内置微动（16 档离屏缓存）+ 自定义微动（复用 shared/micro_motion）
    │   └── effects.js           # 犯困 Z / 传送门 / 晕眩 / 汗滴 / 打字气泡 / 音符 / 提醒牌 / OSD
    │
    ├── pet/                     # 【主桌宠窗口域】（src/js/petmain.js 为兼容入口）
    │   ├── state.js             # 单一运行时状态源 S、常量表、窗口矩形防抖队列
    │   ├── geometry.js          # 多显示器坐标计算、安全区裁剪、缩放保锚（纯几何层）
    │   ├── seat.js              # 窗口定位、任务栏/前景窗吸附落座、多实例状态上报
    │   ├── ring.js              # 圆环快捷菜单与拖拽旋转盘
    │   ├── physics.js           # 拖拽吸附、抛飞物理、边缘偷看、多实例碰撞、传送演出
    │   ├── reactions.js         # 键盘打字、音量/音频听歌、剪贴板、提醒调度与投掷物
    │   └── main.js              # 生命周期装配器（boot / applyConfig / bindEvents / tick）
    │
    ├── panel/                   # 【设置面板域】（src/js/panel.js 为兼容入口，支持独立窗口 & Android 嵌入）
    │   ├── store.js             # 面板共享状态 PS、防抖串行保存队列、更新器状态机、热键捕获
    │   ├── page_actions.js      # 动作开关/顺序/编辑弹窗/角色助手入口
    │   ├── page_look.js         # 外观（顶部合并陪伴概览与快捷操作）/角色/皮肤变体切换
    │   ├── page_remind.js       # 提醒管理
    │   ├── page_ring.js         # 圆环快捷菜单配置
    │   ├── page_setup.js        # 系统设置、全局快捷键、多只大壮、自动更新
    │   ├── page_help.js         # 帮助文档
    │   └── index.js             # initPanel 装配与高 DPR 缩放适配
    │
    ├── calibrator/              # 【角色助手/校准器域】（src/js/calibrator.js 为兼容入口）
    │   ├── state.js             # 集中状态 CS、变体/帧参数访问器、视口画布同步
    │   ├── importer.js          # ZIP/文件夹/JSON/远程导入与运行时代理规范化
    │   ├── media.js             # 原图不可变备份、抠图缓存、GIF 展开与代理压缩
    │   ├── history.js           # Undo/Redo 快照栈、视图缩放、清单导出与自动保存
    │   ├── geometry.js          # OBB 旋转框计算、命中测试与微动/眼眶覆盖层绘制
    │   ├── renderer.js          # 主编辑器画布、任务栏坐姿预览、动作总览网格（复用 shared/micro_motion）
    │   ├── actions_ui.js        # 动作列表拖拽排序、属性弹窗、JSON 弹窗、可拖动分割线
    │   ├── io.js                # 角色 CRUD、IndexedDB 导出目录偏好、文件保存对话框
    │   └── main.js              # 画布指针交互、快捷键、引导流程与 boot 启动
    │
    └── fx.js / sock.js / shot.js # 独立轻量辅助窗口（特效覆盖层 / 飞袜投掷物 / 截图标注）
```

## 2. 跨平台复用契约（Windows / macOS / Android）

1. **零构建原生 ESM**：所有 HTML 入口均保留原有 `src/js/{petmain,panel,calibrator,engine}.js` 兼容门面，`android/app/src/main/assets/pet/` 与 `src/` 保持逐字节镜像一致。
2. **平台能力抽象 (`src/js/bridge.js`)**：
   - Windows / macOS：通过 `window.__TAURI__.core.invoke` 与事件总线通信；
   - Android：通过 `window.PetBridge`（对应 `android/.../PetBridge.kt` 的 `@JavascriptInterface`）通信，不支持的能力（如全局快捷键、桌面右键菜单、多只大壮）自动安全降级；
   - 浏览器预览：自动回退到 `localStorage` 与模拟视口，方便独立调试角色助手。
3. **版本与 CI 契约**：
   - `scripts/verify_version.sh` 校验各处版本号与 Android `versionCode` 递增一致；
   - Windows 构建在编译前运行 `npm test`，标签构建按预发布规则发布 Release。

## 3. 素材与渲染管线

- 显示尺寸以绝对标尺计（5 ~ 150，默认 20），与素材分辨率、透明留白解耦，有效宽度上限 768px。
- 导入、抠图、导出统一 WebP 压缩；多帧 WebP、GIF、APNG 经 `anim_decoder.js` 解码播放。
- 多眼分组异步眨眼与微动由引擎域统一调度，角色助手选区与眼组绑定同步。
