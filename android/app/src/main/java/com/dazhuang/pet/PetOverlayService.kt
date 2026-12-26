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
import android.graphics.Region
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
import android.widget.FrameLayout
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

class PetOverlayService : Service() {
    private lateinit var wm: WindowManager
    private lateinit var web: WebView
    // 根容器：窗口按裁切矩形（人物不透明范围）定大小，WebView 保持整画布大小并用 translation 平移，
    // 这样改裁切只改窗口矩形 + 平移（主线程同一帧完成），不会让 WebView 重排/闪跳
    private lateinit var root: FrameLayout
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

    // 画布几何（逻辑 dp，与前端 S.x/S.y/W/H 同坐标系）与裁切矩形（相对画布左上角）
    private var canvasX = 40
    private var canvasY = 160
    private var canvasW = 220
    private var canvasH = 520
    private var cropX = 0
    private var cropY = 0
    private var cropW = 220
    private var cropH = 520
    // 透明区域穿透：前端命中掩膜 → 原生 TouchableRegion（窗口尺寸固定，换动作不弹跳）
    private var hitMaskW = 0
    private var hitMaskH = 0
    private var hitMaskCells: ByteArray? = null
    @Volatile private var touchRegion: Region? = null
    private var touchRegionApi = false
    // 可见时窗口必须可触摸：Android 12+ 会限制"可穿透点击"的悬浮窗不透明度（≤0.8），
    // 设 FLAG_NOT_TOUCHABLE 会被系统压成半透明、人物透字。透明区穿透交给 TouchableRegion，
    // 隐藏 API 不可用时退回整窗可触摸（窗口已紧贴当前动作可见范围，挡点击范围≈人物）。
    private fun petWindowFlags(): Int {
        var f = petFlags()
        if (petHidden) f = f or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        return f
    }
    // 布局更新合并：setWindowRect 高频调用时只排一个待执行更新（params 已是最新值）
    private var layoutUpdateScheduled = false
    private var lastAppliedRect = IntArray(9) { Int.MIN_VALUE }
    private fun scheduleLayoutUpdate() {
        if (layoutUpdateScheduled) return
        layoutUpdateScheduled = true
        main.post {
            layoutUpdateScheduled = false
            if (!running) return@post
            applyGeometryOnMain()
        }
    }

    /** 主线程统一应用窗口矩形 + WebView 大小/平移（同一帧生效，避免画面跳动） */
    private fun applyGeometryOnMain() {
        if (!running) return
        val d = resources.displayMetrics.density.let { if (it > 0f) it else 1f }
        if (fullscreenPanel) {
            val dm = resources.displayMetrics
            params.width = WindowManager.LayoutParams.MATCH_PARENT
            // 面板全屏时键盘弹出要把窗口底部收上去，输入框才不会被挡住
            params.height = if (imePx > 0) {
                (dm.heightPixels - imePx).coerceAtLeast(dm.heightPixels / 3)
            } else {
                WindowManager.LayoutParams.MATCH_PARENT
            }
            params.x = 0
            params.y = 0
            val lp = web.layoutParams
            if (lp != null && (lp.width != WindowManager.LayoutParams.MATCH_PARENT
                    || lp.height != WindowManager.LayoutParams.MATCH_PARENT)) {
                lp.width = WindowManager.LayoutParams.MATCH_PARENT
                lp.height = WindowManager.LayoutParams.MATCH_PARENT
                web.layoutParams = lp
            }
            web.translationX = 0f
            web.translationY = 0f
        } else {
            val cw = if (cropW > 0) cropW else canvasW.coerceAtLeast(1)
            val ch = if (cropH > 0) cropH else canvasH.coerceAtLeast(1)
            params.x = kotlin.math.round((canvasX + cropX) * d).toInt()
            params.y = kotlin.math.round((canvasY + cropY) * d).toInt()
            params.width = kotlin.math.round(cw * d).toInt()
            params.height = kotlin.math.round(ch * d).toInt()
            val wpx = kotlin.math.round(canvasW.coerceAtLeast(1) * d).toInt()
            val hpx = kotlin.math.round(canvasH.coerceAtLeast(1) * d).toInt()
            val lp = web.layoutParams
            if (lp != null && (lp.width != wpx || lp.height != hpx)) {
                lp.width = wpx
                lp.height = hpx
                web.layoutParams = lp
            }
            web.translationX = -kotlin.math.round(cropX * d).toFloat()
            web.translationY = -kotlin.math.round(cropY * d).toFloat()
        }
        val lp = web.layoutParams
        // flags 也要参与比较：隐藏/显示只改 flags 不改矩形，漏掉会导致窗口一直不可触摸
        val cur = intArrayOf(
            params.x, params.y, params.width, params.height,
            lp?.width ?: 0, lp?.height ?: 0,
            web.translationX.toInt(), web.translationY.toInt(), params.flags
        )
        if (!cur.contentEquals(lastAppliedRect)) {
            lastAppliedRect = cur
            try {
                wm.updateViewLayout(root, params)
            } catch (_: Exception) {
            }
        }
    }

    /** 立即按当前几何更新窗口（主线程） */
    private fun applyParamsNow() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            applyGeometryOnMain()
        } else {
            main.post { applyGeometryOnMain() }
        }
    }

    /** 统一可见性/可触摸判定：面板打开时整屏可见；桌宠模式只在未隐藏/未被键盘收起时显示 */
    private fun applyOverlayVisibility() {
        if (!running) return
        if (fullscreenPanel) {
            web.visibility = View.VISIBLE
            return
        }
        web.visibility = if (petHidden || imeAutoHidden || panelOverlayHidden) View.GONE else View.VISIBLE
        params.flags = petWindowFlags()
        applyParamsNow()
    }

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
        // 部分机型/系统组件被禁用时 PetWebView 构造会抛异常，
        // 这里兜住并停掉服务，避免整个进程闪退
        web = try {
            PetWebView(this)
        } catch (e: Exception) {
            running = false
            stopSelf()
            return
        }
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
        root = FrameLayout(this)
        root.addView(web, FrameLayout.LayoutParams(width, height))
        try {
            wm.addView(root, params)
            // 必须挂在窗口根视图且 addView 之后：挂在未 attach 的 WebView 上
            // 监听进的是 floating observer，窗口的 internal insets 计算不一定走它
            installTouchRegionListener()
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
            // 面板是全屏窗口，键盘弹出时把窗口底部收上去（高度在 applyGeometryOnMain 里按 imePx 算）
            applyParamsNow()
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
                applyOverlayVisibility()
            }
            ACTION_SHOW_PANEL -> ui {
                // 设置页 Activity 关闭时还原悬浮窗
                panelOverlayHidden = false
                applyOverlayVisibility()
            }
            ACTION_QUIT -> quit()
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
        // onCreate 可能在创建 WebView / startForeground 阶段就失败（部分机型
        // WebView 被禁用/无悬浮窗权限），此时 web、wm 仍是未初始化的 lateinit，
        // 直接访问会抛 UninitializedPropertyAccessException，把"启动失败"变成闪退
        if (::web.isInitialized) {
            if (::root.isInitialized) {
                try {
                    wm.removeView(root)
                } catch (e: Exception) {
                    // 忽略
                }
            } else if (::wm.isInitialized) {
                try {
                    wm.removeView(web)
                } catch (e: Exception) {
                    // 忽略
                }
            }
            try {
                web.destroy()
            } catch (e: Exception) {
                // 忽略
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // 竖屏切横屏后，WindowManager 仍按旧方向锚定悬浮窗，
        // 窗口可能被挤到屏幕角落（看起来像是卡住/消失）。
        // 这里先按当前参数重新 apply 一次，随后前端会用新视口尺寸重新下发矩形。
        ui {
            applyParamsNow()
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

    /** 原生像素级 TouchableRegion 是否可用；false 时前端改用紧缩窗口兜底防挡点击 */
    fun isTouchRegionActive(): Boolean = touchRegionApi

    /** 前端命中掩膜（w×h 网格，字符 0/1）→ 窗口可触摸区域；窗口本身尺寸位置不变 */
    fun setHitMask(w: Int, h: Int, cells: String) {
        if (w <= 0 || h <= 0 || cells.length < w * h) return
        val bytes = ByteArray(w * h)
        for (i in 0 until w * h) bytes[i] = if (cells[i].code != 0) 1 else 0
        synchronized(this) {
            hitMaskW = w
            hitMaskH = h
            hitMaskCells = bytes
            rebuildTouchRegionLocked()
        }
        main.post {
            try {
                if (touchRegionApi && ::root.isInitialized) root.requestLayout()
            } catch (_: Exception) {
            }
        }
    }

    /** 掩膜网格 → 窗口坐标系的可触摸 Region（先按画布比例缩放到像素，再减去裁切偏移） */
    private fun rebuildTouchRegionLocked() {
        if (!running) return
        val cells = hitMaskCells
        val w = hitMaskW
        val h = hitMaskH
        if (cells == null || w <= 0 || h <= 0 || fullscreenPanel) {
            touchRegion = null
            return
        }
        val d = resources.displayMetrics.density.let { if (it > 0f) it else 1f }
        val cwDp = if (canvasW > 0) canvasW else 1
        val chDp = if (canvasH > 0) canvasH else 1
        val cW = if (cropW > 0) cropW else cwDp
        val cH = if (cropH > 0) cropH else chDp
        val winW = kotlin.math.round(cW * d).toInt()
        val winH = kotlin.math.round(cH * d).toInt()
        if (winW <= 0 || winH <= 0) {
            touchRegion = null
            return
        }
        val cw = cwDp * d
        val ch = chDp * d
        val offX = cropX * d
        val offY = cropY * d
        val reg = Region()
        var any = false
        for (r in 0 until h) {
            val base = r * w
            var c = 0
            while (c < w) {
                if (cells[base + c].toInt() == 0) {
                    c++
                    continue
                }
                val c0 = c
                while (c < w && cells[base + c].toInt() != 0) c++
                // 每段连续不透明像素并成一条矩形；外扩 1px 让像素边缘更好点中
                val l = kotlin.math.max(0, kotlin.math.floor(c0 * cw / w - offX).toInt() - 1)
                val rr = kotlin.math.min(winW, kotlin.math.ceil(c * cw / w - offX).toInt() + 1)
                val t = kotlin.math.max(0, kotlin.math.floor(r * ch / h - offY).toInt() - 1)
                val b = kotlin.math.min(winH, kotlin.math.ceil((r + 1) * ch / h - offY).toInt() + 1)
                if (rr > l && b > t) {
                    @Suppress("DEPRECATION")
                    reg.op(l, t, rr, b, Region.Op.UNION)
                    any = true
                }
            }
        }
        touchRegion = if (any) reg else null
    }

    /** 反射注册隐藏 API OnComputeInternalInsetsListener：把窗口可触摸区域收缩为人物像素范围，
     *  窗口内其余透明区域完全不挡下层应用（触摸直接落到桌面/其他 App） */
    /** OnComputeInternalInsetsListener 整套是 @hide 隐藏 API，Android 9+ 反射访问会被
     *  hidden API 策略拦截（getMethod/getField 直接抛错），旧代码 catch 后静默退回
     *  整窗可触摸——这正是「边缘透明区点不穿」的根因。先用 meta-reflection 给
     *  ViewTreeObserver 申请豁免（FreeReflection 同款手法），再做正常反射。 */
    private fun exemptHiddenApi() {
        try {
            val forName = Class::class.java.getDeclaredMethod("forName", String::class.java)
            val getDeclaredMethod = Class::class.java.getDeclaredMethod(
                "getDeclaredMethod", String::class.java, arrayOf<Class<*>>()::class.java)
            val vmRuntimeCls = forName.invoke(null, "dalvik.system.VMRuntime") as Class<*>
            val getRuntime = getDeclaredMethod.invoke(
                vmRuntimeCls, "getRuntime", arrayOf<Class<*>>()) as java.lang.reflect.Method
            val setExemptions = getDeclaredMethod.invoke(
                vmRuntimeCls, "setHiddenApiExemptions",
                arrayOf<Class<*>>(Array<String>::class.java)) as java.lang.reflect.Method
            // 前缀不能带结尾分号：InternalInsetsInfo / OnComputeInternalInsetsListener 是
            // 嵌套类，签名是 Landroid/view/ViewTreeObserver$Xxx;，带 ';' 的前缀匹配不到，
            // 导致 setTouchableInsets/touchableRegion 反射失败、退回整窗可触摸（挡点击）。
            setExemptions.invoke(
                getRuntime.invoke(null),
                arrayOf("Landroid/view/ViewTreeObserver", "L"))
        } catch (_: Throwable) {
            // 个别 ROM 连豁免也拦：保持原回退（整窗可触摸），不影响其他功能
        }
    }

    private fun installTouchRegionListener() {
        exemptHiddenApi()
        try {
            val vtoCls = Class.forName("android.view.ViewTreeObserver")
            val listenerCls = Class.forName("android.view.ViewTreeObserver\$OnComputeInternalInsetsListener")
            val infoCls = Class.forName("android.view.ViewTreeObserver\$InternalInsetsInfo")
            val addM = vtoCls.getMethod("addOnComputeInternalInsetsListener", listenerCls)
            val setInsetsM = infoCls.getMethod("setTouchableInsets", Int::class.javaPrimitiveType)
            val regionField = infoCls.getField("touchableRegion")
            val listener = java.lang.reflect.InvocationHandler { proxy, method, args ->
                // Proxy 的 equals/hashCode/toString 必须给真值：返回 null 会在
                // 监听列表的集合操作里 NPE，把监听悄悄弄失效
                when (method?.name) {
                    "hashCode" -> return@InvocationHandler System.identityHashCode(proxy)
                    "equals" -> return@InvocationHandler proxy === args?.firstOrNull()
                    "toString" -> return@InvocationHandler "PetTouchRegionListener"
                }
                if (method != null && method.name == "onComputeInternalInsets"
                    && args != null && args.isNotEmpty()) {
                    try {
                        val info = args[0]
                        val reg = touchRegion
                        if (!fullscreenPanel && reg != null && !reg.isEmpty) {
                            (regionField.get(info) as? Region)?.set(reg)
                            setInsetsM.invoke(info, 3) // TOUCHABLE_INSETS_REGION
                        } else {
                            setInsetsM.invoke(info, 0) // TOUCHABLE_INSETS_FRAME
                        }
                    } catch (_: Throwable) {
                    }
                }
                null
            }
            val proxy = java.lang.reflect.Proxy.newProxyInstance(
                listenerCls.classLoader, arrayOf(listenerCls), listener)
            addM.invoke(root.viewTreeObserver, proxy)
            touchRegionApi = true
        } catch (_: Throwable) {
            // 部分系统/机型屏蔽隐藏 API：退回整窗可触摸（不影响其他功能）
            touchRegionApi = false
        }
    }

    /** 前端下发裁切矩形（相对画布左上角，逻辑 dp）：窗口收缩到当前动作可见范围，
     *  params 位置与 web 平移同帧补偿 crop 偏移，人物视觉位置不变，透明留白不挡点击 */
    fun setCropRect(x: Int, y: Int, w: Int, h: Int) {
        synchronized(this) {
            if (!running) return
            cropX = kotlin.math.max(0, x)
            cropY = kotlin.math.max(0, y)
            cropW = kotlin.math.max(1, w)
            cropH = kotlin.math.max(1, h)
            rebuildTouchRegionLocked()
            scheduleLayoutUpdate()
        }
        main.post {
            try {
                if (touchRegionApi && ::root.isInitialized) root.requestLayout()
            } catch (_: Exception) {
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
        // 桥线程只更新几何字段并排一个 main post（scheduleLayoutUpdate），不再 ui{} 叠一层
        synchronized(this) {
            if (!running) return
            // 面板打开期间前端算出来的仍是桌宠画布尺寸，先记下来，等面板关闭时按它还原
            canvasX = x
            canvasY = y
            canvasW = w
            canvasH = h
            if (fullscreenPanel) return
            rebuildTouchRegionLocked()
            scheduleLayoutUpdate()
        }
    }

    fun showPet(show: Boolean) {
        ui {
            if (!running) return@ui
            petHidden = !show
            if (show) imeAutoHidden = false
            applyOverlayVisibility()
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
            panelOverlayHidden = false
            if (open) {
                // 面板需要可触摸、可聚焦（输入框、滚动），去掉 NOT_FOCUSABLE / NOT_TOUCH_MODAL；
                // 同时去掉 LAYOUT_NO_LIMITS，让整页落在状态栏以下，标题栏不会被状态栏压住
                params.flags = 0
            } else {
                // 关键修复：面板关闭必须还原成桌宠尺寸和常规标志，
                // 否则整屏的不可见窗口会把所有触摸事件吃掉，导致无法滑动、无法切换应用
                params.flags = petWindowFlags()
            }
            try {
                applyGeometryOnMain()
                applyOverlayVisibility()
                web.requestApplyInsets()
                applyImeState()
                // 面板期间 touchRegion 被置空（整窗可触摸），关闭后立刻重建并
                // 触发 insets 重算，否则要等下一次掩膜变化边缘才恢复穿透
                if (!open) {
                    synchronized(this@PetOverlayService) { rebuildTouchRegionLocked() }
                    if (touchRegionApi && ::root.isInitialized) root.requestLayout()
                }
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
        // 「退出」语义是退出整个程序，不只是停掉悬浮服务：
        // 设置页是独立 Activity、首页也还存活，只 stopSelf 会留下一个还在运行的壳。
        // 先走正常 onDestroy 释放悬浮窗，再结束进程，所有 Activity 随进程一起退出。
        stopSelf()
        main.postDelayed({
            android.os.Process.killProcess(android.os.Process.myPid())
        }, 200L)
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
