package app.iptviewer.tv

import android.Manifest.permission.RECORD_AUDIO
import android.annotation.SuppressLint
import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.util.Rational
import android.util.SparseArray
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.core.content.FileProvider
import app.iptviewer.tv.server.Api
import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * The app's one window. From back to front: the theme's colour, the video, web pages, and on top of them the
 * interface (the PC app's, in a WebView), which is see-through where the others show.
 */
class MainActivity : Activity() {
    private lateinit var root: FrameLayout
    private lateinit var ui: WebView
    private lateinit var bridge: Bridge
    private lateinit var player: VideoPlayer
    private lateinit var pages: Pages
    private lateinit var keyboard: Keyboard
    private lateinit var nowPlaying: NowPlaying
    private var picture = JSONObject() // where the interface wants the picture
    private var microphone: PermissionRequest? = null
    private val pressed = SparseArray<(KeyEvent) -> Boolean>() // buttons that are down, and who gets them
    private val remote = Remote { key, repeat -> bridge.emit("key", JSONObject().put("key", key).put("repeat", repeat)) }
    private val saved by lazy { getSharedPreferences("window", Context.MODE_PRIVATE) }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (OldWebView.isTooOld) {
            startActivity(Intent(this, OldWebView::class.java))
            return finish()
        }
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        root = FrameLayout(this).apply { setBackgroundColor(saved.getInt("background", Color.BLACK)) }
        ui = Interface()
        bridge = Bridge(ui, app.api.origin)
        player = VideoPlayer(this, app.api.streams, app.api.upstream.media) { bridge.emit("video", it) }
        pages = Pages(this, root, ui, app.blocker, app.api::isOwn, ::letIn) { bridge.emit("page", it) }
        keyboard = Keyboard(root, { pages.focused != null }) { shown, height ->
            pages.keyboard(if (shown) height else 0f)
            bridge.emit("keyboard", JSONObject().put("shown", shown).put("height", height))
        }
        nowPlaying = NowPlaying(this) { bridge.emit("session", it) }
        root.addView(player.stage, FrameLayout.LayoutParams(0, 0))
        root.addView(ui, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false) // so the keyboard's size gets as far as Keyboard
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
        // The window got another size (picture-in-picture): everything moves along.
        root.addOnLayoutChangeListener { _, l, t, r, b, ol, ot, or, ob ->
            if (r - l != or - ol || b - t != ob - ot) root.post {
                place()
                pages.lay()
            }
        }
        answer()
        letIn()
        ui.loadUrl("${app.api.origin}/")
        ui.requestFocus()
    }

    /** Gives the interface the key to the local server (see Api.kt). */
    private fun letIn() = CookieManager.getInstance().setCookie(app.api.origin, "${Api.COOKIE}=${app.api.secret}; Path=/; HttpOnly; SameSite=Strict")

    /** What the interface can ask for (window.native in tv/web/js/boot.js). */
    private fun answer() = with(bridge) {
        // The page (re)started: nothing is playing as far as it knows.
        on("hello") {
            player.stop()
            pages.close()
        }
        on("background") { a ->
            val color = Color.parseColor(a.getString(0))
            root.setBackgroundColor(color)
            saved.edit().putInt("background", color).apply() // so the next start has the right colour at once
        }
        on("leave") { moveTaskToBack(true) }
        on("pip") { enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9)).build()) }
        on("session") { a -> nowPlaying.update(a.getJSONObject(0)) }
        // The TV's installer takes over: it asks, installs, and offers to open the app again.
        on("update:run") { a ->
            val file = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", app.api.file(a.getString(0)))
            startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(file, "application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
            true
        }

        on("video:open") { a -> a.getJSONObject(0).run { player.open(getInt("seq"), getString("type"), getString("url"), getString("quality")) } }
        on("video:stop") { player.stop() }
        on("video:play") { player.play() }
        on("video:pause") { player.pause() }
        on("video:volume") { a -> player.volume(a.getDouble(0)) }
        on("video:level") { a -> player.level(a.getInt(0)) }
        on("video:place") { a ->
            picture = a.getJSONObject(0)
            place()
        }
        pages.answer(this)

        on("text") { a -> keyboard.inTextBox = a.getBoolean(0) }
        on("keyboard:open") { keyboard.open(pages.focused ?: ui) }
        on("keyboard:close") { keyboard.close(ui) }
    }

    /** Puts the picture where the interface has its place for it. Sizes are parts (0 to 1) of the window. */
    private fun place() {
        val p = picture
        if (p.length() == 0) return
        player.stage.visibility = if (p.getBoolean("shown")) View.VISIBLE else View.INVISIBLE
        player.stage.fit = p.getString("fit")
        val left = (p.getDouble("x") * root.width).roundToInt()
        val top = (p.getDouble("y") * root.height).roundToInt()
        val right = ((p.getDouble("x") + p.getDouble("w")) * root.width).roundToInt()
        val bottom = ((p.getDouble("y") + p.getDouble("h")) * root.height).roundToInt()
        player.stage.layoutParams = FrameLayout.LayoutParams(right - left, bottom - top).apply {
            leftMargin = left
            topMargin = top
        }
    }

    /**
     * A press belongs to where it began, until the button is let go: holding OK on "YouTube" in the side menu mustn't
     * go on to pick a video there, and the interface has to hear that a button it got is up again.
     */
    override fun dispatchKeyEvent(e: KeyEvent): Boolean {
        val up = e.action == KeyEvent.ACTION_UP
        if (!up && e.repeatCount == 0) pressed.put(e.keyCode, taker(e))
        val take = pressed.get(e.keyCode) ?: return true
        if (up) pressed.remove(e.keyCode)
        return take(e)
    }

    /** Who gets a button that was just pressed. */
    private fun taker(e: KeyEvent): (KeyEvent) -> Boolean {
        val page = pages.focused
        if (keyboard.wants(e)) {
            bridge.emit("keyboard:open")
            return { true }
        }
        if (remote.takes(e, page != null)) return { remote.handle(it).let { true } }
        if (page == null && keyboard.passes(e)) {
            val key = if (e.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) "ArrowLeft" else "ArrowRight"
            return { if (it.action == KeyEvent.ACTION_DOWN) remote.press(key, it.repeatCount > 0).let { true } else true }
        }
        // Who gets the keys is up to the interface, wherever Android put its focus after a click.
        val to = page ?: ui
        return {
            when {
                !to.isAttachedToWindow || (to === ui && it.repeatCount > 0 && !goesOn(it)) -> true
                to.isFocused -> super.dispatchKeyEvent(it)
                else -> to.dispatchKeyEvent(it)
            }
        }
    }

    /** Held a moment too long, OK mustn't count twice. (A WebView doesn't tell its page which presses are repeats.) */
    private fun goesOn(e: KeyEvent) = e.keyCode in REPEATS || (keyboard.inTextBox && (e.isPrintingKey || e.keyCode in ERASE))

    override fun onPictureInPictureModeChanged(on: Boolean, config: Configuration) {
        super.onPictureInPictureModeChanged(on, config)
        bridge.emit("pip", on)
    }

    override fun onRequestPermissionsResult(code: Int, names: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(code, names, results)
        microphone?.run { if (results.firstOrNull() == PERMISSION_GRANTED) grant(resources) else deny() }
        microphone = null
    }

    // Another app or the TV's home screen is in front: the interface stops the channel, and goes on when it is back.
    override fun onStart() {
        super.onStart()
        ui.onResume()
        pages.show()
        bridge.emit("app:shown")
    }

    override fun onStop() {
        bridge.emit("app:hidden")
        pages.hide()
        ui.onPause()
        super.onStop()
    }

    override fun onDestroy() {
        super.onDestroy()
        if (!::ui.isInitialized) return // see OldWebView
        nowPlaying.release()
        player.release()
        pages.close()
        ui.destroy()
    }

    /** The interface. It is laid out 1280 wide, whatever the TV's resolution (the viewport in index.html). */
    @SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
    private inner class Interface : WebView(this@MainActivity) {
        init {
            setBackgroundColor(Color.TRANSPARENT)
            defaultFocusHighlightEnabled = false
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            with(settings) {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportZoom(false)
                setNeedInitialFocus(false)
                textZoom = 100
            }
            webViewClient = Client()
            webChromeClient = Chrome()
        }

        override fun onKeyPreIme(keyCode: Int, e: KeyEvent): Boolean {
            keyboard.closing(e)
            return super.onKeyPreIme(keyCode, e)
        }
    }

    private inner class Client : WebViewClient() {
        // Only the interface itself runs here; websites open in their own WebViews.
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = !request.url.toString().startsWith("${app.api.origin}/")

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.w("IPTViewer", "The interface's process ended (crashed: ${detail.didCrash()}); starting it again")
            recreate()
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onConsoleMessage(m: ConsoleMessage): Boolean {
            if (BuildConfig.DEBUG || m.messageLevel() >= ConsoleMessage.MessageLevel.WARNING) {
                Log.println(if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.ERROR else Log.INFO, "IPTViewer", "${m.message()} (${m.sourceId().substringAfterLast('/')}:${m.lineNumber()})")
            }
            return true
        }

        /** Only the microphone, for talking in Watch together. Android asks the first time. */
        override fun onPermissionRequest(request: PermissionRequest) {
            if (!request.resources.contentEquals(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))) return request.deny()
            if (checkSelfPermission(RECORD_AUDIO) == PERMISSION_GRANTED) return request.grant(request.resources)
            microphone = request
            requestPermissions(arrayOf(RECORD_AUDIO), 1)
        }

        /** Without this a <video> with nothing in it shows a grey play button. */
        override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
    }

    private companion object {
        val REPEATS = setOf(KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_PAGE_UP, KeyEvent.KEYCODE_PAGE_DOWN)
        val ERASE = setOf(KeyEvent.KEYCODE_DEL, KeyEvent.KEYCODE_FORWARD_DEL, KeyEvent.KEYCODE_SPACE)
    }
}
