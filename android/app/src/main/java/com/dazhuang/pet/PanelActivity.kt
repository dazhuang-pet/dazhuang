package com.dazhuang.pet

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader

/**
 * 独立设置页 Activity（安卓端长按桌宠或点托盘都跳到这里）：
 * - 全屏 WebView 加载 panel.html，所有配置读写与悬浮窗共用 SharedPreferences
 * - Activity 天然支持返回手势/物理返回键，不会像悬浮窗全屏那样锁死整个屏幕
 * - 打开时通知 Service 隐藏悬浮桌宠，关闭时还原
 */
class PanelActivity : Activity() {
    private lateinit var web: WebView
    private var bridgeRef: PetBridge? = null
    private var pendingZipCbId: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 防止 Activity 被系统回收重建后 WebView 自己处理 savedInstanceState 报错
        WebView.setWebContentsDebuggingEnabled(false)

        web = WebView(this).apply {
            setBackgroundColor(Color.WHITE)
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = true
                mediaPlaybackRequiresUserGesture = false
                // 让 WebView 里的点击不会触发 Activity 的返回栈错误
                builtInZoomControls = false
            }
        }

        // PetBridge 里 closePanel() 调用这个 lambda 会 finish Activity
        val bridge = PetBridge(
            this,
            web,
            closeAction = { finish() },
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
                        PetBridge.resolveAsync(web, cbId, org.json.JSONObject().put("__error", e.message ?: "无法打开文件选择器").toString())
                    }
                }
            }
        )
        bridgeRef = bridge
        web.addJavascriptInterface(bridge, "PetBridge")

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

        setContentView(web)
        // 设为可接收键盘焦点，否则输入框打不开软键盘
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

        val page = intent.getStringExtra("page") ?: "look"
        web.loadUrl("https://appassets.androidplatform.net/assets/pet/panel.html?page=$page")
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_PICK_ZIP) {
            val cbId = pendingZipCbId ?: return
            pendingZipCbId = null
            val uri = if (resultCode == RESULT_OK) data?.data else null
            if (uri == null) {
                PetBridge.resolveAsync(web, cbId, "null")
                return
            }
            Thread {
                val res = CharacterStore.importCharacterZip(this, uri)
                PetBridge.resolveAsync(web, cbId, res)
            }.start()
        }
    }

    override fun onResume() {
        super.onResume()
        // 如果 Service 还没启动且用户未主动关闭悬浮窗，尝试拉起；
        // 无悬浮窗权限时不启动（service 里 addView 会抛错），设置页本身可独立用
        val userClosed = getSharedPreferences("pet", Context.MODE_PRIVATE)
            .getBoolean("user_closed", false)
        if (!userClosed && !PetOverlayService.running && Settings.canDrawOverlays(this)) {
            try {
                startForegroundService(Intent(this, PetOverlayService::class.java))
            } catch (_: Exception) { /* Service 没声明 foregroundType 或已运行 */ }
        }
    }

    override fun onBackPressed() {
        // 如果 WebView 内部有历史，优先让它回退（例如子页导航）
        if (web.canGoBack()) {
            web.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        bridgeRef = null
        try {
            // WebView 仍挂在窗口上时直接 destroy 会残留/抛错，先摘下来再销毁
            (web.parent as? android.view.ViewGroup)?.removeView(web)
            web.stopLoading()
            web.destroy()
        } catch (_: Exception) {
            // WebView 未初始化或已销毁：忽略
        }
    }

    companion object {
        private const val REQ_PICK_ZIP = 4021

        fun launch(ctx: Context, page: String = "look") {
            val intent = Intent(ctx, PanelActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                putExtra("page", page)
            }
            ctx.startActivity(intent)
        }
    }
}
