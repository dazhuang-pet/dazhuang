package com.dazhuang.pet

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.Switch
import android.widget.TextView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.RoundedBitmapDrawableFactory
import androidx.webkit.WebViewAssetLoader

/**
 * APP 首页：底部「首页 / 设置」两个标签页，微信式切换。
 * - 首页：桌宠大小 + 常用开关 + 启动/关闭（与详细设置同一套卡片视觉）
 * - 设置：内嵌 panel.html（与长按桌宠打开的详细设置完全同一份页面）
 */
class MainActivity : Activity() {
    private val prefs by lazy { getSharedPreferences("pet", Context.MODE_PRIVATE) }
    private lateinit var contentHost: FrameLayout
    private lateinit var homeScroll: ScrollView
    private lateinit var configHost: LinearLayout
    private lateinit var tabBar: LinearLayout
    private var scaleLabel: TextView? = null

    private var web: WebView? = null
    private var bridgeRef: PetBridge? = null
    private var pendingZipCbId: String? = null
    private var lastSizePushAt = 0L
    private var tab = 0
    private val tabIcons = mutableListOf<ImageView>()
    private val tabLabels = mutableListOf<TextView>()

    // 与 panel.css 保持一致的配色，首页和详细设置视觉统一
    private val cInk = Color.rgb(30, 41, 59)
    private val cInk2 = Color.rgb(100, 116, 139)
    private val cBrand = Color.rgb(58, 132, 255)
    private val cBrand2 = Color.rgb(37, 99, 235)
    private val cLine = Color.rgb(226, 232, 240)
    private val cBg = Color.rgb(248, 250, 255)
    private val cTabOff = Color.rgb(138, 148, 166)

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(cBg)
        }

        contentHost = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
        }
        root.addView(contentHost)

        // 首页内容
        homeScroll = ScrollView(this).apply { isFillViewport = true }
        val homeRoot = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
        }
        homeScroll.addView(homeRoot, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
        contentHost.addView(homeScroll, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))

        // 顶部头像 + 标题（和详细设置面板头部一致的样式）
        homeRoot.addView(buildHeader())
        configHost = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        homeRoot.addView(configHost)

        // 底部切换栏
        root.addView(View(this).apply {
            setBackgroundColor(cLine)
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
        })
        tabBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(58))
            addView(tabItem(R.drawable.ic_tab_home, "首页", 0))
            addView(tabItem(R.drawable.ic_tab_settings, "设置", 1))
        }
        root.addView(tabBar)

        // 手势条/导航栏安全区（仅取导航栏高度，排除软键盘 IME，防输入法弹出时撑高底部 tabBar）
        root.setOnApplyWindowInsetsListener { v, insets ->
            val navBottom = androidx.core.view.WindowInsetsCompat.toWindowInsetsCompat(insets, v)
                .getInsets(androidx.core.view.WindowInsetsCompat.Type.navigationBars()).bottom
            tabBar.layoutParams = (tabBar.layoutParams as LinearLayout.LayoutParams).apply {
                height = dp(58) + navBottom
            }
            tabBar.setPadding(0, 0, 0, navBottom)
            insets
        }

        setContentView(root)
        updateTabs()

        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this,
                arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
        if (Settings.canDrawOverlays(this) &&
            !prefs.getBoolean("user_closed", false)) {
            // 打开 APP 首页即确保桌宠在显示状态（之前可能被「隐藏桌宠」收起来了）；
            // 但用户主动关闭过桌宠时不复活，须点「启动悬浮桌宠」才再开
            ContextCompat.startForegroundService(this,
                Intent(this, PetOverlayService::class.java)
                    .setAction(PetOverlayService.ACTION_SHOW_PET))
        }
    }

    // ---------- 顶部标题 ----------
    private fun buildHeader(): View {
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(2), dp(2), dp(2), dp(16))
        }
        val avatar = ImageView(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(42), dp(42))
            contentDescription = "大壮"
            try {
                assets.open("pet/assets/avatar_shy.webp").use { stream ->
                    val bmp = BitmapFactory.decodeStream(stream)
                    if (bmp != null) {
                        setImageDrawable(
                            RoundedBitmapDrawableFactory.create(resources, bmp)
                                .apply { isCircular = true })
                    }
                }
            } catch (e: Exception) {
                // 素材缺失时不显示头像，不影响功能
            }
        }
        val texts = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), 0, 0, 0)
        }
        texts.addView(TextView(this).apply {
            text = "大壮桌宠"
            textSize = 19f
            setTextColor(cInk)
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        })
        texts.addView(TextView(this).apply {
            text = "安卓版 · 桌面悬浮桌宠"
            textSize = 12f
            setTextColor(cInk2)
            setPadding(0, dp(3), 0, 0)
        })
        head.addView(avatar)
        head.addView(texts)
        return head
    }

    // ---------- 底部标签 ----------
    private fun tabItem(iconRes: Int, label: String, index: Int): View {
        val item = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f)
            isClickable = true
            setOnClickListener { showTab(index) }
        }
        val icon = ImageView(this).apply {
            setImageResource(iconRes)
            layoutParams = LinearLayout.LayoutParams(dp(22), dp(22))
        }
        val text = TextView(this).apply {
            text = label
            textSize = 11f
            gravity = Gravity.CENTER
            setPadding(0, dp(2), 0, 0)
        }
        item.addView(icon)
        item.addView(text)
        tabIcons.add(icon)
        tabLabels.add(text)
        return item
    }

    private fun updateTabs() {
        tabIcons.forEachIndexed { i, iv ->
            iv.setColorFilter(if (i == tab) cBrand else cTabOff)
        }
        tabLabels.forEachIndexed { i, tv ->
            tv.setTextColor(if (i == tab) cBrand else cTabOff)
            tv.paint.isFakeBoldText = i == tab
        }
    }

    private fun showTab(index: Int) {
        tab = index
        val usingSettings = index == 1
        homeScroll.visibility = if (usingSettings) View.GONE else View.VISIBLE
        if (usingSettings) {
            val existed = web != null
            ensureWeb()
            web?.visibility = View.VISIBLE
            if (existed) {
                // 切回设置页时刷新 panel.js 配置，与首页滑杆/提醒保持一致
                web?.let { PetBridge.emit(it, "panel-open", "{\"page\":\"look\"}") }
            }
            // 保持悬浮桌宠可见，方便实时查看设置与换肤效果
        } else {
            web?.visibility = View.GONE
            rebuild()
        }
        updateTabs()
    }

    /** 懒加载设置页 WebView（与 PanelActivity 加载同一份 panel.html） */
    private fun ensureWeb() {
        if (web != null) return
        val w = WebView(this).apply {
            setBackgroundColor(cBg)
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = true
                mediaPlaybackRequiresUserGesture = false
                builtInZoomControls = false
            }
        }
        val bridge = PetBridge(
            this,
            w,
            closeAction = { runOnUiThread { showTab(0) } },
            pickZipAction = { cbId ->
                runOnUiThread {
                    pendingZipCbId = cbId
                    try {
                        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "*/*"
                            putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream"))
                        }
                        @Suppress("DEPRECATION")
                        startActivityForResult(intent, REQ_PICK_ZIP)
                    } catch (e: Exception) {
                        pendingZipCbId = null
                        PetBridge.resolveAsync(w, cbId, org.json.JSONObject().put("__error", e.message ?: "无法打开文件选择器").toString())
                    }
                }
            }
        )
        bridgeRef = bridge
        w.addJavascriptInterface(bridge, "PetBridge")
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/petchar/", WebViewAssetLoader.InternalStoragePathHandler(this, CharacterStore.charactersDir(this)))
            .build()
        w.webViewClient = object : WebViewClient() {
            // 带 PetBridge 的 WebView 只允许停留在本地 assets 页，
            // 页面内外部链接不得在桥内导航到远程页
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean = request.url.host != "appassets.androidplatform.net"

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return loader.shouldInterceptRequest(request.url)
            }
        }
        contentHost.addView(w, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        w.loadUrl("https://appassets.androidplatform.net/assets/pet/panel.html?page=look")
        web = w
    }

    override fun onResume() {
        super.onResume()
        if (tab == 0) rebuild()
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_PICK_ZIP) {
            val cbId = pendingZipCbId ?: return
            pendingZipCbId = null
            val w = web ?: return
            val uri = if (resultCode == RESULT_OK) data?.data else null
            if (uri == null) {
                PetBridge.resolveAsync(w, cbId, "null")
                return
            }
            Thread {
                val res = CharacterStore.importCharacterZip(this, uri)
                PetBridge.resolveAsync(w, cbId, res)
            }.start()
        }
    }

    override fun onBackPressed() {
        if (tab == 1) {
            showTab(0)
            return
        }
        super.onBackPressed()
    }

    override fun onDestroy() {
        super.onDestroy()
        PetOverlayService.onPanelOpen(false)
        bridgeRef = null
        val w = web
        web = null
        if (w != null) {
            try {
                // 先摘出内容容器再 destroy，避免仍在窗口上时销毁 WebView 报错/泄漏
                contentHost.removeView(w)
                w.stopLoading()
                w.destroy()
            } catch (e: Exception) {
                // 忽略
            }
        }
    }

    // ---------- 首页 UI ----------
    private fun rebuild() {
        configHost.removeAllViews()
        val p = readPet()

        // 桌宠大小（与设置页统一使用 10~150 尺寸刻度，并绑定当前角色）
        val sizeCard = card("桌宠大小")
        scaleLabel = TextView(this).apply {
            text = p.size.toString()
            textSize = 13f
            setTextColor(cBrand)
            gravity = Gravity.END
        }
        val scaleHead = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        scaleHead.addView(TextView(this).apply {
            text = "拖动滑杆调整桌宠大小（与设置页实时同步）"
            textSize = 13f
            setTextColor(cInk2)
        }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        scaleHead.addView(scaleLabel)
        val seek = SeekBar(this).apply {
            max = 140
            progress = (p.size - 10).coerceIn(0, 140)
            progressTintList = ColorStateList.valueOf(cBrand)
            thumbTintList = ColorStateList.valueOf(cBrand)
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(sb: SeekBar?, value: Int, fromUser: Boolean) {
                    val sz = (value + 10).coerceIn(10, 150)
                    scaleLabel?.text = sz.toString()
                    if (fromUser) {
                        val nowMs = System.currentTimeMillis()
                        if (nowMs - lastSizePushAt >= 80L) {
                            lastSizePushAt = nowMs
                            writePet("size", sz.toString())
                        }
                    }
                }
                override fun onStartTrackingTouch(sb: SeekBar?) {}
                override fun onStopTrackingTouch(sb: SeekBar?) {
                    val sz = ((sb?.progress ?: 25) + 10).coerceIn(10, 150)
                    scaleLabel?.text = sz.toString()
                    writePet("size", sz.toString())
                }
            })
        }
        sizeCard.addView(scaleHead)
        sizeCard.addView(seek)
        configHost.addView(sizeCard)

        // 常用开关
        val box = card("常用配置")
        switchRow(box, "顺序播放", "按动作列表顺序循环，关闭则随机", p.seq) {
            writePet("seq", if (it) "1" else "0")
        }
        switchRow(box, "长按打开面板", "长按桌宠也能打开完整设置面板", p.rightClick) {
            writePet("right_click", if (it) "1" else "0")
        }
        switchRow(box, "剪贴板提醒", "复制内容后点桌宠即可加提醒", p.clip) {
            writePet("clip", if (it) "1" else "0")
        }
        switchRow(box, "听歌检测", "有声音时自动戴耳机", p.music) {
            writePet("music", if (it) "1" else "0")
        }
        switchRow(box, "记住位置", "下次启动回到上次的位置", p.remember) {
            writePet("remember", if (it) "1" else "0")
        }
        configHost.addView(box)

        // 操作
        val act = card("操作")
        act.addView(button("启动悬浮桌宠", true) {
            if (!Settings.canDrawOverlays(this)) {
                startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")))
            } else {
                prefs.edit().putBoolean("user_closed", false).apply()
                // 带动作启动：已经在运行时会顺手把被隐藏的桌宠显示回来
                ContextCompat.startForegroundService(this,
                    Intent(this, PetOverlayService::class.java)
                        .setAction(PetOverlayService.ACTION_SHOW_PET))
            }
        })
        act.addView(button("关闭悬浮桌宠", false) {
            prefs.edit().putBoolean("user_closed", true).apply()
            stopService(Intent(this, PetOverlayService::class.java))
        })
        configHost.addView(act)
    }

    private fun card(title: String): LinearLayout {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(13), dp(16), dp(13))
            background = GradientDrawable().apply {
                cornerRadius = dp(16).toFloat()
                setColor(Color.WHITE)
            }
        }
        val params = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        params.bottomMargin = dp(12)
        box.layoutParams = params
        box.addView(TextView(this).apply {
            text = title
            textSize = 12f
            setTextColor(cInk2)
            setPadding(0, 0, 0, dp(4))
        })
        return box
    }

    private fun switchRow(
        parent: LinearLayout, title: String, desc: String, value: Boolean,
        onChange: (Boolean) -> Unit
    ) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(9), 0, dp(9))
        }
        val texts = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 0, dp(8), 0)
        }
        texts.addView(TextView(this).apply {
            text = title
            textSize = 15f
            setTextColor(cInk)
        })
        texts.addView(TextView(this).apply {
            text = desc
            textSize = 12f
            setTextColor(Color.rgb(120, 132, 150))
            setPadding(0, dp(2), 0, 0)
        })
        val sw = Switch(this).apply {
            isChecked = value
            // 开关颜色跟随品牌蓝，和详细设置里的开关一致
            thumbTintList = ColorStateList(
                arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
                intArrayOf(cBrand, Color.WHITE))
            trackTintList = ColorStateList(
                arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
                intArrayOf(Color.argb(90, 58, 132, 255), Color.rgb(226, 232, 240)))
            setOnCheckedChangeListener { _, v -> onChange(v) }
        }
        row.addView(texts, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        row.addView(sw)
        parent.addView(row)
    }

    private fun button(text: String, primary: Boolean, onClick: () -> Unit): Button {
        val btn = Button(this).apply {
            this.text = text
            textSize = 15f
            isAllCaps = false
            setOnClickListener { onClick() }
        }
        btn.background = GradientDrawable().apply {
            cornerRadius = dp(12).toFloat()
            setColor(if (primary) cBrand else Color.rgb(238, 243, 252))
        }
        btn.setTextColor(if (primary) Color.WHITE else cBrand2)
        val params = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(46))
        params.bottomMargin = dp(8)
        btn.layoutParams = params
        return btn
    }

    // ---------- 配置读写（与桌宠共用 SharedPreferences 里的 pet.ini 文本） ----------
    private class PetValues {
        var size = 15
        var seq = true
        var rightClick = true
        var clip = true
        var music = true
        var remember = true
    }

    private fun iniText(): String = prefs.getString("ini", "") ?: ""

    private fun activeCharId(text: String): String =
        iniGet(text, "pet", "character")?.takeIf { it.isNotBlank() } ?: "dazhuang"

    private fun readPet(): PetValues {
        val v = PetValues()
        val txt = iniText()
        val charSec = "char:${activeCharId(txt)}"
        val sz = (iniGet(txt, charSec, "size")
            ?: iniGet(txt, "pet", "size"))?.toFloatOrNull()
        if (sz != null) {
            v.size = Math.round(sz).coerceIn(10, 150)
        } else {
            val legacyScale = (iniGet(txt, charSec, "scale")
                ?: iniGet(txt, "pet", "scale"))?.toFloatOrNull()
            if (legacyScale != null) {
                v.size = Math.round(legacyScale * 50f).coerceIn(10, 150)
            }
        }
        v.seq = iniGet(txt, "pet", "seq") != "0"
        v.rightClick = iniGet(txt, "pet", "right_click") != "0"
        v.clip = iniGet(txt, "pet", "clip") != "0"
        v.music = iniGet(txt, "pet", "music") != "0"
        v.remember = iniGet(txt, "pet", "remember") != "0"
        return v
    }

    private fun writePet(key: String, value: String) {
        val txt = iniText()
        var next = iniSet(txt, "pet", key, value)
        if (key == "size") {
            val charSec = "char:${activeCharId(txt)}"
            next = iniSet(next, charSec, "size", value)
            // 清除旧 scale，避免前端 getActiveCharState 读到陈旧 scale 覆盖新 size
            next = iniRemove(next, charSec, "scale")
            next = iniRemove(next, "pet", "scale")
        }
        prefs.edit().putString("ini", next).commit()
        PetOverlayService.requestReload(this)
    }

    private fun iniRemove(text: String, section: String, key: String): String {
        val out = mutableListOf<String>()
        var cur = ""
        for (raw in text.split("\n")) {
            val line = raw.trim()
            if (line.startsWith("[") && line.endsWith("]")) {
                cur = line.substring(1, line.length - 1).trim()
                out.add(raw)
                continue
            }
            if (cur == section && line.isNotEmpty() && !line.startsWith(";") && !line.startsWith("#")) {
                val j = line.indexOf('=')
                if (j > 0 && line.substring(0, j).trim() == key) continue
            }
            out.add(raw)
        }
        return out.joinToString("\n")
    }

    private fun iniGet(text: String, section: String, key: String): String? {
        var cur = ""
        for (raw in text.split("\n")) {
            val line = raw.trim()
            if (line.isEmpty() || line.startsWith(";") || line.startsWith("#")) continue
            if (line.startsWith("[") && line.endsWith("]")) {
                cur = line.substring(1, line.length - 1).trim()
                continue
            }
            if (cur != section) continue
            val i = line.indexOf('=')
            if (i > 0 && line.substring(0, i).trim() == key) {
                return line.substring(i + 1).trim()
            }
        }
        return null
    }

    private fun iniSet(text: String, section: String, key: String, value: String): String {
        val lines = text.split("\n").toMutableList()
        var cur = ""
        var sectionAt = -1
        var lastAt = -1
        var keyAt = -1
        for ((i, raw) in lines.withIndex()) {
            val line = raw.trim()
            if (line.isEmpty() || line.startsWith(";") || line.startsWith("#")) continue
            if (line.startsWith("[") && line.endsWith("]")) {
                cur = line.substring(1, line.length - 1).trim()
                if (cur == section) {
                    sectionAt = i
                    lastAt = i
                }
                continue
            }
            if (cur == section) {
                lastAt = i
                val j = line.indexOf('=')
                if (j > 0 && line.substring(0, j).trim() == key) keyAt = i
            }
        }
        val newLine = "$key = $value"
        when {
            keyAt >= 0 -> lines[keyAt] = newLine
            sectionAt >= 0 -> {
                // 插在本节最后一行之后，保持配置项紧跟所属分区
                val at = if (lastAt >= 0) lastAt + 1 else sectionAt + 1
                lines.add(at, newLine)
            }
            else -> {
                if (lines.isNotEmpty() && lines.last().isNotBlank()) lines.add("")
                lines.add("[$section]")
                lines.add(newLine)
            }
        }
        return lines.joinToString("\n")
    }

    companion object {
        private const val REQ_PICK_ZIP = 4021
    }
}
