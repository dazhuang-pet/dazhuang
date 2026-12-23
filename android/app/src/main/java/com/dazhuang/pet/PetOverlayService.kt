package com.dazhuang.pet

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

class PetOverlayService : Service() {
    private lateinit var wm: WindowManager
    private lateinit var web: WebView
    private lateinit var params: WindowManager.LayoutParams
    private lateinit var audio: AudioManager
    private var fullscreenPanel = false
    private var petHidden = false
    private var panelOverlayHidden = false
    private var lastAudioPlaying: Boolean? = null
    private var powerManager: PowerManager? = null
    // 输入法（软键盘）当前高度；桌宠或面板据此避让
    private var imePx = 0
    private var imeAutoHidden = false
    private val main = Handler(Looper.getMainLooper())

    // 面板打开前的桌宠窗口尺寸与位置（单位：WebView 逻辑像素，和前端 layout.W/H 一致）
    private val lastPetRect = IntArray(4)

    // 安卓没有系统级的“扬声器采样”接口，用 AudioManager.isMusicActive 判断
    // 当前是否有媒体在出声，等价于原版“有声音就戴耳机”的判定
    private val audioTick = object : Runnable {
        override fun run() {
            if (!running) return
            val interactive = try {
                powerManager?.isInteractive != false
            } catch (_: Exception) {
                true
            }
            if (!interactive || petHidden || panelOverlayHidden || fullscreenPanel) {
                if (lastAudioPlaying == true) {
                    lastAudioPlaying = false
                    PetBridge.emit(web, "audio", "{\"peak\":0.0}")
                }
                main.postDelayed(this, 2000L)
                return
            }
            val playing = try {
                audio.isMusicActive
            } catch (e: Exception) {
                false
            }
            if (playing || lastAudioPlaying != false) {
                val peak = if (playing) 0.06 else 0.0
                PetBridge.emit(web, "audio", "{\"peak\":$peak}")
            }
            lastAudioPlaying = playing
            main.postDelayed(this, AUDIO_POLL_MS)
        }
    }

    private fun ui(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
        } else {
            main.post(block)
        }
    }

    /** 面板是整屏悬浮窗，用返回键兜底关闭，避免页面卡住时退不出来；同时采集屏幕原始触摸坐标防窗口跟随漂移 */
    private inner class PetWebView(ctx: android.content.Context) : WebView(ctx) {
        override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
            val d = resources.displayMetrics.density.let { if (it > 0f) it else 1f }
            rawTouchX = ev.rawX / d
            rawTouchY = ev.rawY / d
            rawTouchTs = System.currentTimeMillis()
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> rawTouchDown = true
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    rawTouchDown = false
                    main.post {
                        try {
                            evaluateJavascript("window.__petNativeTouchEnd && window.__petNativeTouchEnd()", null)
                        } catch (_: Exception) {}
                    }
                }
            }
            return super.dispatchTouchEvent(ev)
        }

        override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
            if (fullscreenPanel &&
                event.keyCode == android.view.KeyEvent.KEYCODE_BACK &&
                event.action == android.view.KeyEvent.ACTION_UP) {
                setPanel(false, "home")
                return true
            }
            return super.dispatchKeyEvent(event)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    /** 桌宠常规窗口标志：不抢焦点、可超出屏幕边界、触摸不阻塞窗口外的应用 */
    private fun petFlags(): Int = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
        WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL

    override fun onCreate() {
        super.onCreate()
        running = true
        captureContext(this)
        startForegroundNotification()
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        web = PetWebView(this)
        web.setBackgroundColor(Color.TRANSPARENT)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            mediaPlaybackRequiresUserGesture = false
        }
        val density = resources.displayMetrics.density
        val width = (220 * density).toInt()
        val height = (520 * density).toInt()
        lastPetRect[0] = 40
        lastPetRect[1] = 160
        lastPetRect[2] = 220
        lastPetRect[3] = 520
        params = WindowManager.LayoutParams(
            width, height,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            petFlags(),
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (40 * density).toInt()
            y = (160 * density).toInt()
        }
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/petchar/", WebViewAssetLoader.InternalStoragePathHandler(this, CharacterStore.charactersDir(this)))
            .build()
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: android.webkit.WebResourceRequest
            ): Boolean = request.url.host != "appassets.androidplatform.net"

            override fun shouldInterceptRequest(
                view: WebView,
                request: android.webkit.WebResourceRequest
            ): android.webkit.WebResourceResponse? {
                return loader.shouldInterceptRequest(request.url)
            }
        }
        web.addJavascriptInterface(PetBridge(this, web, closeAction = null), "PetBridge")
        installImeWatcher()
        web.loadUrl("https://appassets.androidplatform.net/assets/pet/pet.html")
        try {
            wm.addView(web, params)
        } catch (e: Exception) {
            // 无悬浮窗权限等情况下 addView 抛错：停掉自己而不是崩溃，
            // 用户授权后从首页「启动悬浮桌宠」再拉起
            running = false
            stopSelf()
            return
        }
        audio = getSystemService(AUDIO_SERVICE) as AudioManager
        powerManager = getSystemService(POWER_SERVICE) as? PowerManager
        panelOverlayHidden = false
        lastAudioPlaying = null
        main.postDelayed(audioTick, AUDIO_POLL_MS)
    }

    /** 监听软键盘：键盘弹出时面板上移、桌宠自动让开，不会被输入法压住 */
    private fun installImeWatcher() {
        web.setOnApplyWindowInsetsListener { _, insets ->
            val ime = if (Build.VERSION.SDK_INT >= 30) {
                insets.getInsets(WindowInsets.Type.ime()).bottom
            } else {
                @Suppress("DEPRECATION")
                insets.systemWindowInsetBottom
            }
            onImeChanged(ime)
            insets
        }
    }

    private fun onImeChanged(ime: Int) {
        if (ime == imePx) return
        imePx = ime
        ui { applyImeState() }
    }

    private fun applyImeState() {
        val dm = resources.displayMetrics
        if (fullscreenPanel) {
            // 面板是全屏窗口，键盘弹出时把窗口底部收上去，输入框才不会被挡住
            val target = if (imePx > 0) {
                (dm.heightPixels - imePx).coerceAtLeast(dm.heightPixels / 3)
            } else {
                WindowManager.LayoutParams.MATCH_PARENT
            }
            if (params.height != target) {
                params.height = target
                try {
                    wm.updateViewLayout(web, params)
                } catch (e: Exception) {
                    // 忽略
                }
            }
            return
        }
        // 桌宠模式下：人物被键盘盖住时先收起来，键盘收起再放出来
        val covered = imePx > 0 && (params.y + params.height) > dm.heightPixels - imePx
        if (covered && !imeAutoHidden) {
            imeAutoHidden = true
            if (!petHidden) web.visibility = View.GONE
        } else if (!covered && imeAutoHidden) {
            imeAutoHidden = false
            if (!petHidden) web.visibility = View.VISIBLE
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_RELOAD -> PetBridge.emit(web, "panel-cmd", "{\"cmd\":\"reload\"}")
            ACTION_BROADCAST -> {
                val ev = intent.getStringExtra("event") ?: ""
                val pl = intent.getStringExtra("payload") ?: "{}"
                if (ev.isNotEmpty()) PetBridge.emit(web, ev, pl)
            }
            ACTION_OPEN_PANEL -> setPanel(true, intent.getStringExtra("page") ?: "look")
            ACTION_SHOW_PET -> {
                getSharedPreferences("pet", Context.MODE_PRIVATE)
                    .edit().putBoolean("user_closed", false).apply()
                showPet(true)
                PetBridge.emit(web, "panel-cmd", "{\"cmd\":\"set-hidden\",\"hidden\":false}")
            }
            ACTION_HIDE_PANEL -> ui {
                // 保持悬浮桌宠在设置页期间可见并可拖动，方便实时预览大小/角色/皮肤/动作效果
                panelOverlayHidden = false
                if (!petHidden) {
                    web.visibility = if (!imeAutoHidden) View.VISIBLE else View.GONE
                    params.flags = petFlags()
                    try { wm.updateViewLayout(web, params) } catch (_: Exception) {}
                }
            }
            ACTION_SHOW_PANEL -> ui {
                // 设置页 Activity 关闭时还原悬浮窗
                panelOverlayHidden = false
                if (!petHidden) {
                    web.visibility = if (!imeAutoHidden) View.VISIBLE else View.GONE
                    params.flags = petFlags()
                    try { wm.updateViewLayout(web, params) } catch (_: Exception) {}
                }
            }
            ACTION_QUIT -> stopSelf()
        }
        return START_STICKY
    }

    private fun startForegroundNotification() {
        val channelId = "dazhuang_pet"
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(channelId) == null) {
                nm.createNotificationChannel(NotificationChannel(
                    channelId, "桌宠悬浮窗", NotificationManager.IMPORTANCE_LOW))
            }
        }
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, channelId)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val notification = builder
            .setContentTitle("大壮桌宠")
            .setContentText("悬浮桌宠正在运行")
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .build()
        startForeground(1001, notification)
    }

    override fun onDestroy() {
        running = false
        main.removeCallbacks(audioTick)
        super.onDestroy()
        try {
            wm.removeView(web)
        } catch (e: Exception) {
            // 忽略
        }
        web.destroy()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // 竖屏切横屏后，WindowManager 仍按旧方向锚定悬浮窗，
        // 窗口可能被挤到屏幕角落（看起来像是卡住/消失）。
        // 这里先按当前参数重新 apply 一次，随后前端会用新视口尺寸重新下发矩形。
        ui {
            try {
                wm.updateViewLayout(web, params)
            } catch (e: Exception) {
                // 忽略
            }
            // 悬浮窗尺寸不随屏幕旋转变化，WebView 不会收到 resize，
            // 显式通知前端重新夹取坐标，避免旋转后人物卡在屏幕外
            try {
                web.evaluateJavascript(
                    "window.__petViewportChanged && window.__petViewportChanged()",
                    null
                )
            } catch (e: Exception) {
                // 忽略
            }
        }
    }

    fun setWindowRect(xIn: Int, yIn: Int, wIn: Int, hIn: Int) {
        val dm = resources.displayMetrics
        val d0 = if (dm.density > 0f) dm.density else 1f
        val sw = (dm.widthPixels / d0).toInt()
        val sh = (dm.heightPixels / d0).toInt()
        val w = wIn.coerceIn(16, maxOf(16, sw * 2))
        val h = hIn.coerceIn(16, maxOf(16, sh * 2))
        val x = xIn.coerceIn(-sw, sw * 2)
        val y = yIn.coerceIn(-sh, sh * 2)
        ui {
            if (!running) return@ui
            // 面板打开期间前端算出来的仍是桌宠尺寸，先记下来，等面板关闭时按它还原
            lastPetRect[0] = x
            lastPetRect[1] = y
            lastPetRect[2] = w
            lastPetRect[3] = h
            if (fullscreenPanel) return@ui
            val nx = Math.round(x * d0)
            val ny = Math.round(y * d0)
            val nw = Math.round(w * d0)
            val nh = Math.round(h * d0)
            if (params.x == nx && params.y == ny && params.width == nw && params.height == nh) {
                return@ui
            }
            params.x = nx
            params.y = ny
            params.width = nw
            params.height = nh
            try {
                wm.updateViewLayout(web, params)
            } catch (e: Exception) {
                // 忽略
            }
        }
    }

    fun showPet(show: Boolean) {
        ui {
            if (!running) return@ui
            petHidden = !show
            if (!fullscreenPanel) {
                params.flags = if (show) petFlags()
                else petFlags() or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            }
            val visible = show && !imeAutoHidden && !panelOverlayHidden
            web.visibility = if (visible) View.VISIBLE else View.GONE
            if (!fullscreenPanel) {
                try {
                    wm.updateViewLayout(web, params)
                } catch (e: Exception) {
                    // 忽略
                }
            }
        }
    }

    fun setPanel(open: Boolean, page: String) {
        ui {
            if (!running) return@ui
            if (open == fullscreenPanel) {
                // 状态没变化时只把页面发过去，避免重复改窗口尺寸
                if (open) PetBridge.emit(web, "panel-open", "{\"page\":\"$page\"}")
                return@ui
            }
            fullscreenPanel = open
            val d = resources.displayMetrics.density
            if (open) {
                params.width = WindowManager.LayoutParams.MATCH_PARENT
                params.height = WindowManager.LayoutParams.MATCH_PARENT
                params.x = 0
                params.y = 0
                // 面板需要可触摸、可聚焦（输入框、滚动），去掉 NOT_FOCUSABLE / NOT_TOUCH_MODAL；
                // 同时去掉 LAYOUT_NO_LIMITS，让整页落在状态栏以下，标题栏不会被状态栏压住
                params.flags = 0
            } else {
                // 关键修复：面板关闭必须还原成桌宠尺寸和常规标志，
                // 否则整屏的不可见窗口会把所有触摸事件吃掉，导致无法滑动、无法切换应用
                params.width = (lastPetRect[2] * d).toInt()
                params.height = (lastPetRect[3] * d).toInt()
                params.x = (lastPetRect[0] * d).toInt()
                params.y = (lastPetRect[1] * d).toInt()
                params.flags = if (petHidden) petFlags() or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                else petFlags()
            }
            try {
                wm.updateViewLayout(web, params)
                web.requestApplyInsets()
                applyImeState()
            } catch (e: Exception) {
                // 忽略
            }
            val event = if (open) "panel-open" else "panel-close"
            val payload = if (open) "{\"page\":\"$page\"}" else "{}"
            PetBridge.emit(web, event, payload)
        }
    }

    fun installApk(path: String): Boolean {
        return try {
            val file = java.io.File(path)
            if (!file.isFile) return false
            val uri = androidx.core.content.FileProvider.getUriForFile(
                this, "$packageName.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
            true
        } catch (e: Exception) {
            false
        }
    }

    fun quit() {
        // 用户主动退出：记下状态，打开 APP 首页时不自动复活
        getSharedPreferences("pet", Context.MODE_PRIVATE)
            .edit().putBoolean("user_closed", true).apply()
        stopSelf()
    }

    companion object {
        const val ACTION_RELOAD = "com.dazhuang.pet.RELOAD"
        const val ACTION_BROADCAST = "com.dazhuang.pet.BROADCAST"
        const val ACTION_OPEN_PANEL = "com.dazhuang.pet.OPEN_PANEL"
        const val ACTION_SHOW_PET = "com.dazhuang.pet.SHOW_PET"
        const val ACTION_QUIT = "com.dazhuang.pet.QUIT"

        const val AUDIO_POLL_MS = 500L

        @Volatile
        var running = false
            private set

        @Volatile private var rawTouchX = Float.NaN
        @Volatile private var rawTouchY = Float.NaN
        @Volatile private var rawTouchDown = false
        @Volatile private var rawTouchTs = 0L

        fun getRawTouchJson(): String {
            val o = JSONObject()
                .put("down", rawTouchDown)
                .put("ts", rawTouchTs)
            val x = rawTouchX
            val y = rawTouchY
            if (!x.isNaN() && !x.isInfinite()) o.put("x", x.toDouble())
            if (!y.isNaN() && !y.isInfinite()) o.put("y", y.toDouble())
            return o.toString()
        }

        /** 设置页（PanelActivity）打开时 Service 暂时把悬浮窗收起来，避免两层叠在一起；
         *  Activity 关闭时再还原 */
        fun onPanelOpen(open: Boolean) {
            if (!running) return
            try {
                val ctx = appContext ?: return
                ctx.startService(Intent(ctx, PetOverlayService::class.java)
                    .setAction(if (open) ACTION_HIDE_PANEL else ACTION_SHOW_PANEL))
            } catch (_: Exception) {}
        }

        // 上面两个 action：隐藏/还原悬浮窗（但不改 window 尺寸，只是设 NOT_TOUCHABLE + GONE/VISIBLE）
        const val ACTION_HIDE_PANEL = "com.dazhuang.pet.HIDE_PANEL"
        const val ACTION_SHOW_PANEL = "com.dazhuang.pet.SHOW_PANEL"

        @Volatile
        private var appContext: android.content.Context? = null

        fun captureContext(ctx: android.content.Context) {
            appContext = ctx.applicationContext
        }

        fun requestReload(ctx: Context) {
            if (!running) return
            try {
                ctx.startService(Intent(ctx, PetOverlayService::class.java)
                    .setAction(ACTION_RELOAD))
            } catch (_: Exception) {}
        }

        /** 设置页（独立 WebView）把自己的命令转给悬浮桌宠，避免改完不生效 */
        fun broadcast(ctx: Context, event: String, payload: String) {
            if (!running) return
            try {
                ctx.startService(Intent(ctx, PetOverlayService::class.java)
                    .setAction(ACTION_BROADCAST)
                    .putExtra("event", event)
                    .putExtra("payload", payload))
            } catch (_: Exception) {}
        }

        fun requestOpenPanel(ctx: Context, page: String) {
            // 已改走独立 Activity：这里也直接启动 Activity，不再绕 Service 改窗口尺寸
            PanelActivity.launch(ctx, page)
        }
    }
}
