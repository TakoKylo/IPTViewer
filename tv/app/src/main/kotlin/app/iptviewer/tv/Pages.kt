package app.iptviewer.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.SystemClock
import android.util.Log
import android.view.ContextThemeWrapper
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.ProfileStore
import androidx.webkit.ScriptHandler
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.iptviewer.tv.adblock.Blocker
import app.iptviewer.tv.adblock.Kind
import app.iptviewer.tv.adblock.Page
import app.iptviewer.tv.adblock.Stub
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.roundToInt

/**
 * Websites: the Web section, and YouTube's TV app. Each <webview> of the interface (tv/web/js/webview.js) is a
 * WebView here, right behind the see-through interface. Like on the PC they are walled off from the app: their own
 * cookies and storage, no way to the app's server or its messages, and no camera, microphone or location.
 */
class Pages(
    private val activity: Activity,
    private val root: FrameLayout,
    private val ui: View,
    private val blocker: Blocker,
    private val isOwnServer: (Uri) -> Boolean,
    private val letIn: () -> Unit,
    private val tell: (JSONObject) -> Unit,
) {
    private val open = LinkedHashMap<Int, Site>()

    /** The page that has the remote and the keyboard now; null: the interface has them. */
    private var typing: Site? = null
    private var privateRound = 0
    private var keyboard = 0f

    init {
        // What private mode left behind, if the app was stopped in the middle of it.
        if (PROFILES) ProfileStore.getInstance().run { allProfileNames.filter { it.startsWith("private") }.forEach(::deleteProfile) }
    }

    fun answer(bridge: Bridge) = with(bridge) {
        fun site(m: JSONObject) = open[m.getInt("id")]
        on("page:open") { a -> a.getJSONObject(0).let { m -> open[m.getInt("id")] = Site(m) } }
        on("page:load") { a -> a.getJSONObject(0).let { m -> site(m)?.load(m.getString("url"), m.getJSONObject("rules")) } }
        on("page:close") { a -> open.remove(a.getInt(0))?.close() }
        on("page:place") { a -> a.getJSONObject(0).let { m -> site(m)?.place(m) } }
        on("page:go") { a -> a.getJSONObject(0).let { m -> site(m)?.web?.goBackOrForward(m.getInt("step")) } }
        on("page:mute") { a ->
            if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) a.getJSONObject(0).let { m -> site(m)?.web?.let { WebViewCompat.setAudioMuted(it, m.getBoolean("muted")) } }
        }
        on("page:zoom") { a -> a.getJSONObject(0).let { m -> site(m)?.zoom(m.getJSONObject("zooms")) } }
        on("page:point") { a -> a.getJSONObject(0).let { m -> site(m)?.point(m) } }
        on("page:tap") { a -> a.getJSONObject(0).let { m -> site(m)?.tap(m) } }
        on("page:wheel") { a -> a.getJSONObject(0).let { m -> site(m)?.wheel(m) } }
        on("page:key") { a -> a.getJSONObject(0).let { m -> site(m)?.key(KeyEvent.keyCodeFromString("KEYCODE_${m.getString("key")}")) } }
        on("page:text") { a -> a.getJSONObject(0).let { m -> site(m)?.text(m.getString("text")) } }
        on("page:focus") { a -> open[a.getInt(0)]?.focus() }
        on("page:blur") { a -> if (typing?.id == a.getInt(0)) release() }
        on("page:unfull") { open.values.forEach { it.leaveFullscreen() } }
        later("page:js") { a, answer ->
            val web = a.getJSONObject(0).let { site(it)?.web } ?: return@later answer.done()
            web.evaluateJavascript(a.getJSONObject(0).getString("code")) { answer.done(JSONTokener(it).nextValue()) }
        }
        later("page:typing") { a, answer -> open[a.getInt(0)]?.isTyping(answer) ?: answer.done(false) }
        on("web:stats") { a ->
            blocker.start()
            JSONObject().put("blocked", open[a.getInt(0)]?.blocked?.get() ?: 0).put("adblock", blocker.status())
        }
        later("web:update-filters") { _, answer -> blocker.refresh { status -> ui.post { answer.done(status) } } }
        on("web:clear") { a -> clear(a.getString(0)) }
        on("twitch:cookie") { twitchCookies()["auth-token"] ?: "" }
        on("twitch:forget") {
            val jar = jar(WEB)
            for (name in twitchCookies().keys) for (domain in listOf("", "; Domain=.twitch.tv")) jar.setCookie(TWITCH, "$name=; Path=/; Max-Age=0$domain")
            jar.flush()
        }
    }

    // ---------------------------------------------------------------- the remote and the keyboard

    /** Where key presses go when it isn't the interface. */
    val focused get() = typing?.front

    private fun release() {
        val site = typing
        typing = null
        site?.lay() // it may have made room for the on-screen keyboard
        if (!ui.isFocused) ui.requestFocus()
    }

    /** The on-screen keyboard covers this part of the window (0 to 1): the page being typed on makes room. */
    fun keyboard(covered: Float) {
        keyboard = covered
        val site = typing ?: return
        site.lay()
        if (covered > 0) ui.postDelayed({ site.web?.evaluateJavascript("document.activeElement?.scrollIntoView({ block: 'center' })", null) }, 250)
    }

    fun lay() = open.values.forEach { it.lay() }

    // ---------------------------------------------------------------- the app goes to the background and comes back

    fun hide() = open.values.forEach {
        it.web?.evaluateJavascript(PAUSE, null)
        it.web?.onPause()
    }

    fun show() = open.values.forEach { if (it.shown) it.web?.onResume() }

    fun close() {
        open.values.forEach { it.close() }
        open.clear()
    }

    // ---------------------------------------------------------------- cookies and other site data

    /** Each kind of page has its own cookies, logins and files (WebViews from before 2024 share them). */
    private fun profileOf(partition: String) = when (partition) {
        "persist:web" -> WEB
        "persist:youtube" -> "youtube"
        else -> "private-$privateRound-$partition"
    }

    private fun jar(profile: String): CookieManager = if (PROFILES) ProfileStore.getInstance().getOrCreateProfile(profile).cookieManager else CookieManager.getInstance()

    /**
     * private: what private mode left. history: pages and cached files; cookies and logins stay.
     * all: everything. (The pages themselves are closed by the interface.)
     */
    private fun clear(what: String) {
        if (PROFILES) {
            val profiles = ProfileStore.getInstance().allProfileNames
            for (name in profiles.filter { it.startsWith("private") }) wipe(name)
            privateRound++ // the next private pages start in a new one
            if (what == "all") for (name in listOf(WEB, "youtube")) wipe(name)
            if (what == "history") for (name in listOf(WEB, "youtube")) if (name in profiles) blank(name).run {
                clearCache(true)
                destroy()
            }
        } else {
            if (what == "all") {
                CookieManager.getInstance().removeAllCookies { letIn() }
                WebStorage.getInstance().deleteAllData()
            }
        }
        if (what != "private") ui.let { (it as WebView).clearCache(true) } // channel logos
    }

    private fun wipe(profile: String) {
        val p = ProfileStore.getInstance().getOrCreateProfile(profile)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
            WebStorageCompat.deleteBrowsingData(p.webStorage) {}
        } else {
            p.cookieManager.removeAllCookies(null)
            p.cookieManager.flush()
            p.webStorage.deleteAllData()
            blank(profile).run {
                clearCache(true)
                destroy()
            }
        }
    }

    private fun blank(profile: String) = WebView(activity).also { WebViewCompat.setProfile(it, profile) }

    private fun twitchCookies(): Map<String, String> =
        jar(open.values.firstOrNull { it.partition == "web-private" }?.let { profileOf(it.partition) } ?: WEB).getCookie(TWITCH).orEmpty()
            .split(';').map { it.trim() }.filter { '=' in it }.associate { it.substringBefore('=') to it.substringAfter('=') }

    // ---------------------------------------------------------------- one page

    private inner class Site(m: JSONObject) {
        val id = m.getInt("id")
        val partition: String = m.getString("partition")
        private val youtube = partition in listOf("persist:youtube", "youtube-private")
        private val light = m.getBoolean("light")
        private var zooms: JSONObject = m.getJSONObject("zooms")
        private var scripts = emptyList<ScriptHandler>()

        var web: WebView? = null
        private var full: View? = null // a video (or anything else) the page shows on the full screen
        private var fullDone: WebChromeClient.CustomViewCallback? = null
        val front: View? get() = full ?: web

        /** Where it goes, in parts of the window. */
        private var box = JSONObject()
        val shown get() = box.optBoolean("shown")

        // For the ad blocker, which works on other threads.
        val blocked = AtomicInteger()
        @Volatile private var page = Page("")
        @Volatile private var address = ""
        @Volatile private var blocking = false
        @Volatile private var adfree = false
        @Volatile private var allowed = emptySet<String>()

        private var fresh = false // a new page, not a step within one
        private var status = 200
        private var failed = "" // the address that could not be opened; Android puts a page of its own there
        private var tapped = 0L

        init {
            load(m.getString("url"), m.getJSONObject("rules"))
        }

        private fun say(what: String, more: JSONObject = JSONObject()) = tell(more.put("id", id).put("what", what))
        private fun where() = JSONObject().put("url", web?.url ?: address).put("back", web?.canGoBack() == true).put("forward", web?.canGoForward() == true)

        /** An empty [url] reloads the page. */
        fun load(url: String, rules: JSONObject) {
            blocking = !youtube && rules.optBoolean("adblock", true)
            adfree = if (youtube) rules.optBoolean("youtube", true) else blocking
            allowed = rules.optJSONArray("allow")?.let { a -> (0 until a.length()).map(a::getString).toSet() } ?: emptySet()
            if (blocking) blocker.start()
            failed = ""
            if (!PROFILES && "private" in partition) return fail(url, "private pages need a newer Android System WebView. Update it in Google Play")
            val view = web ?: create().also { web = it }
            say("start")
            setScripts(view)
            if (url.isEmpty() && view.url != null) view.reload() else view.loadUrl(url.ifEmpty { address })
        }

        /** What runs first on every page. */
        private fun setScripts(view: WebView) {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
            scripts.forEach { it.remove() }
            val list = arrayListOf(asset("page-size.js").replace("ZOOMS", zooms.toString()).replace("WIDTH", if (youtube) "1920" else "1280") to setOf("*"))
            if (adfree) list += asset(if (youtube) "youtube-tv.js" else "youtube-web.js") to setOf("https://*.youtube.com")
            if (youtube) list += asset("youtube-menu.js") to setOf("https://*.youtube.com")
            scripts = list.map { (code, sites) -> WebViewCompat.addDocumentStartJavaScript(view, code, sites) }
        }

        fun zoom(all: JSONObject) {
            zooms = all
            val view = web ?: return
            setScripts(view)
            val width = (1280 / zooms.optDouble(page.host, 1.0)).roundToInt()
            view.evaluateJavascript("for (const m of document.querySelectorAll('meta[name=\"viewport\" i]')) m.content = 'width=$width, user-scalable=no'", null)
        }

        @SuppressLint("SetJavaScriptEnabled")
        private fun create(): WebView {
            val theme = if (light) android.R.style.Theme_Material_Light_NoActionBar else android.R.style.Theme_Material_NoActionBar
            val view = WebView(ContextThemeWrapper(activity, theme)) // the theme says what "prefers-color-scheme" is
            if (PROFILES) WebViewCompat.setProfile(view, profileOf(partition))
            jar(profileOf(partition)).setAcceptThirdPartyCookies(view, true)
            with(view.settings) {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportZoom(false)
                setNeedInitialFocus(false) // or getting the focus would move it to the page's first link
                setGeolocationEnabled(false)
                allowFileAccess = false
                allowContentAccess = false
                textZoom = 100
                userAgentString = if (youtube) TV_AGENT else DESKTOP_AGENT.replace("%", Regex("Chrome/(\\d+)").find(userAgentString)?.groupValues?.get(1) ?: "120")
                if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) WebSettingsCompat.setRequestedWithHeaderOriginAllowList(this, emptySet())
            }
            view.setBackgroundColor(if (light && !youtube) Color.WHITE else Color.BLACK)
            view.defaultFocusHighlightEnabled = false
            view.isVerticalScrollBarEnabled = false
            view.webViewClient = Client()
            view.webChromeClient = Chrome()
            view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, true) // when memory is short, a page that isn't shown goes first
            watchWorkers()
            root.addView(view, root.indexOfChild(ui), FrameLayout.LayoutParams(0, 0))
            lay(view)
            return view
        }

        /** Scripts that sites leave running in the background ask for things without going through [Client]. */
        private fun watchWorkers() {
            val client = object : ServiceWorkerClient() {
                override fun shouldInterceptRequest(request: WebResourceRequest) = check(request)
            }
            if (PROFILES) ProfileStore.getInstance().getOrCreateProfile(profileOf(partition)).serviceWorkerController.setServiceWorkerClient(client)
            else ServiceWorkerController.getInstance().setServiceWorkerClient(client)
        }

        fun close() {
            leaveFullscreen()
            if (typing === this) release()
            web?.let {
                web = null
                root.removeView(it)
                it.destroy()
            }
        }

        // ------------------------------------------------------------ place

        fun place(m: JSONObject) {
            val was = shown
            box = m
            lay()
            if (shown != was) web?.run { if (shown) onResume() else onPause() }
        }

        fun lay(view: View? = web) {
            view ?: return
            val visible = shown && full == null
            view.visibility = if (visible) View.VISIBLE else View.INVISIBLE
            full?.visibility = if (shown) View.VISIBLE else View.INVISIBLE
            val left = (box.optDouble("x", 0.0) * root.width).roundToInt()
            val top = (box.optDouble("y", 0.0) * root.height).roundToInt()
            val right = ((box.optDouble("x", 0.0) + box.optDouble("w", 0.0)) * root.width).roundToInt()
            var bottom = ((box.optDouble("y", 0.0) + box.optDouble("h", 0.0)) * root.height).roundToInt()
            if (typing === this && keyboard > 0) bottom = minOf(bottom, ((1 - keyboard) * root.height).roundToInt())
            // (A page keeps its size while it isn't shown: otherwise it would lay itself out for nothing.)
            if (right > left && bottom > top) view.layoutParams = FrameLayout.LayoutParams(right - left, bottom - top).apply {
                leftMargin = left
                topMargin = top
            }
        }

        fun leaveFullscreen() {
            val view = full ?: return
            full = null
            root.removeView(view)
            fullDone?.onCustomViewHidden()
            fullDone = null
            lay()
            if (typing === this) web?.requestFocus()
            say("fullscreen", JSONObject().put("on", false))
        }

        // ------------------------------------------------------------ pointer and keys

        private fun touch(action: Int, m: JSONObject, since: Long, scroll: Float = 0f) {
            val view = front ?: return
            val tap = action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_UP
            val finger = MotionEvent.PointerProperties().apply { toolType = if (tap) MotionEvent.TOOL_TYPE_FINGER else MotionEvent.TOOL_TYPE_MOUSE }
            val at = MotionEvent.PointerCoords().apply {
                x = (m.getDouble("x") * root.width).toFloat()
                y = (m.getDouble("y") * root.width).toFloat()
                pressure = 1f
                size = 1f
                setAxisValue(MotionEvent.AXIS_VSCROLL, scroll)
            }
            val source = if (tap) InputDevice.SOURCE_TOUCHSCREEN else InputDevice.SOURCE_MOUSE
            val e = MotionEvent.obtain(since, SystemClock.uptimeMillis(), action, 1, arrayOf(finger), arrayOf(at), 0, 0, 1f, 1f, 0, 0, source, 0)
            if (tap) view.dispatchTouchEvent(e) else view.dispatchGenericMotionEvent(e)
            e.recycle()
        }

        private var hovering = false

        /** The pointer moved: menus that open under a mouse do so here too. */
        fun point(m: JSONObject) {
            val now = SystemClock.uptimeMillis()
            if (!hovering) touch(MotionEvent.ACTION_HOVER_ENTER, m, now)
            hovering = true
            touch(MotionEvent.ACTION_HOVER_MOVE, m, now)
        }

        fun tap(m: JSONObject) {
            val now = SystemClock.uptimeMillis()
            tapped = now
            focus()
            touch(MotionEvent.ACTION_DOWN, m, now)
            ui.postDelayed({ touch(MotionEvent.ACTION_UP, m, now) }, 60)
            say("focus")
        }

        fun wheel(m: JSONObject) {
            val step = ViewConfiguration.get(activity).scaledVerticalScrollFactor
            touch(MotionEvent.ACTION_SCROLL, m, SystemClock.uptimeMillis(), (m.getDouble("dy") * root.width / step).toFloat())
        }

        fun key(code: Int) {
            val view = front ?: return
            view.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
            view.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
        }

        fun text(text: String) {
            KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents(text.toCharArray())?.forEach { front?.dispatchKeyEvent(it) }
        }

        fun focus() {
            typing = this
            front?.let { if (!it.isFocused) it.requestFocus() }
        }

        /** Did the last click land in a text box? The page needs a moment to work that out. */
        fun isTyping(answer: Answer) {
            val view = front ?: return answer.done(false)
            when {
                view.onCheckIsTextEditor() -> answer.done(true)
                SystemClock.uptimeMillis() - tapped > 500 -> answer.done(false)
                else -> ui.postDelayed({ isTyping(answer) }, 50)
            }
        }

        // ------------------------------------------------------------ what it may load, and ads

        /** Null: let it through. Runs on other threads. */
        private fun check(r: WebResourceRequest): WebResourceResponse? {
            if (isOwnServer(r.url)) return answerOf(Stub.NOTHING)
            val url = r.url.toString()
            if (youtube) return if (adfree && YOUTUBE_ADS.containsMatchIn(url)) answerOf(Stub.NOTHING) else null
            if (r.isForMainFrame) {
                page = Page(r.url.host?.lowercase() ?: "")
                address = url
                blocked.set(0)
                return null
            }
            if (!blocking || !url.startsWith("http")) return null
            val now = page
            if (isAllowed(now.host)) return null
            val rules = blocker.rules(wait = true) ?: return null
            if (rules.offFor(address, now)) return null
            val accept = r.requestHeaders["Accept"] ?: r.requestHeaders["accept"]
            val stub = rules.check(url, now, Kind.guess(r.method, accept.orEmpty(), r.url.lastPathSegment.orEmpty())) ?: return null
            blocked.incrementAndGet()
            return answerOf(stub)
        }

        private fun isAllowed(host: String) = allowed.any { host == it || host.endsWith(".$it") }

        /** Hides ad boxes: the ones the lists know for this site, then by the names that are used on the page. */
        private fun tidy(view: WebView, byName: Boolean) {
            if (!blocking || isAllowed(page.host)) return
            val rules = blocker.rules() ?: return
            val (at, url) = page to address
            if (!byName) return hide(view, rules.hidden(url, at, null))
            view.evaluateJavascript(NAMES) { json ->
                val names = (JSONTokener(json).nextValue() as? JSONArray) ?: return@evaluateJavascript
                if (web === view && page === at) hide(view, rules.hidden(url, at, (0 until names.length()).map(names::getString)))
            }
        }

        private fun hide(view: WebView, selectors: List<String>) {
            if (selectors.isEmpty()) return
            val css = selectors.joinToString("\n") { "$it{display:none!important}" }
            view.evaluateJavascript("{const s=new CSSStyleSheet();s.replaceSync(${JSONObject.quote(css)});document.adoptedStyleSheets=[...document.adoptedStyleSheets,s]}", null)
        }

        private inner class Client : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = check(request)

            /** Links to other apps ("intent:", "market:", …) and to the app's own server lead nowhere. */
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.scheme !in WEB_SCHEMES || isOwnServer(request.url)) return true
                if (request.isForMainFrame) say("start")
                return false
            }

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                fresh = true
                status = 200
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                val arrived = fresh && url != failed
                fresh = false
                failed = ""
                if (!arrived) return say("history", where())
                say("commit", where().put("code", status))
                tidy(view, byName = false)
            }

            override fun onPageCommitVisible(view: WebView, url: String) {
                view.setBackgroundColor(Color.WHITE) // what pages without a colour of their own count on
                tidy(view, byName = true)
            }

            override fun onPageFinished(view: WebView, url: String) {
                say("stop", where())
                for (wait in listOf(0L, 1500L, 5000L)) ui.postDelayed({ if (web === view) tidy(view, byName = true) }, wait)
                if (!youtube) view.evaluateJavascript(ICONS) { say("icons", JSONObject().put("icons", JSONTokener(it).nextValue() as? JSONArray ?: JSONArray())) }
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame) status = response.statusCode
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) fail(request.url.toString(), error.description.toString().removePrefix("net::"))
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                if (error.url == address || address.isEmpty()) fail(error.url, "its security certificate is not valid")
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.w("IPTViewer", "A page's process ended (crashed: ${detail.didCrash()})")
                close()
                fail(address, "the page stopped working")
                return true
            }

            /** Without this, arrow keys the page has no use for would move the focus to the interface. */
            override fun onUnhandledKeyEvent(view: WebView, event: KeyEvent) {}
        }

        private fun fail(url: String, text: String) {
            if (address.isEmpty()) address = url
            failed = url
            say("fail", JSONObject().put("url", url).put("code", -1).put("text", text))
        }

        private inner class Chrome : WebChromeClient() {
            override fun onReceivedTitle(view: WebView, title: String?) = say("title", JSONObject().put("title", title.orEmpty()))
            override fun onCloseWindow(window: WebView) = say("close")
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
            override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

            /** (Pages can't write to the app's log. Only the YouTube section's script calls the app this way, see tv/web/assets.mjs.) */
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                if (youtube && m.message() in CALLS) say(m.message().substringAfter(' '))
                return true
            }

            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                leaveFullscreen()
                full = view
                fullDone = callback
                view.setBackgroundColor(Color.BLACK)
                (view.parent as? ViewGroup)?.removeView(view)
                root.addView(view, root.indexOfChild(ui), FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
                lay()
                if (typing === this@Site) view.requestFocus()
                say("fullscreen", JSONObject().put("on", true))
            }

            override fun onHideCustomView() = leaveFullscreen()
        }
    }

    private fun asset(name: String) = activity.assets.open(name).bufferedReader().use { it.readText() }

    private companion object {
        val PROFILES = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
        const val WEB = "web"
        const val TWITCH = "https://www.twitch.tv/"
        val WEB_SCHEMES = setOf("http", "https", "about", "blob", "data")

        // How a Samsung TV introduces itself (see TV_UA in src/web-main.js), and a Chrome browser on a computer.
        const val TV_AGENT = "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36"
        const val DESKTOP_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%.0.0.0 Safari/537.36"

        /** Ad servers the YouTube section never needs (YT_AD_URL in src/web-main.js). */
        val YOUTUBE_ADS = Regex("^https?://(?:[^/]+\\.)?(?:doubleclick\\.net|googlesyndication\\.com|googleadservices\\.com)/|^https?://(?:www\\.|m\\.)?youtube\\.com/(?:pagead/|api/stats/ads|get_midroll_)")

        /** ← had nowhere to go in YouTube, and its "Exit". */
        val CALLS = setOf("IPTViewer: left", "IPTViewer: close")

        const val PAUSE = "document.querySelectorAll('video, audio').forEach((m) => { try { m.pause(); } catch {} })"
        const val ICONS = "[...document.querySelectorAll('link[rel~=\"icon\" i]')].map((l) => l.href).concat(location.origin + '/favicon.ico')"
        const val NAMES = "(() => { const s = new Set(); for (const e of document.querySelectorAll('[id], [class]')) { if (e.id) s.add('#' + e.id); for (const c of e.classList) s.add('.' + c); } return [...s]; })()"

        fun answerOf(stub: Stub): WebResourceResponse {
            val (type, code, body) = when (stub) {
                Stub.NOTHING -> Triple("text/plain", 403, "")
                Stub.SCRIPT -> Triple("application/javascript", 200, "")
                Stub.TEXT -> Triple("text/plain", 200, "")
                Stub.IMAGE -> Triple("image/gif", 200, "GIF89a\u0001\u0000\u0001\u0000\u0080\u0000\u0000\u0000\u0000\u0000\u00ff\u00ff\u00ff!\u00f9\u0004\u0001\u0000\u0000\u0000\u0000,\u0000\u0000\u0000\u0000\u0001\u0000\u0001\u0000\u0000\u0002\u0001D\u0000;")
                Stub.FRAME -> Triple("text/html", 200, "<!DOCTYPE html>")
                Stub.STYLE -> Triple("text/css", 200, "")
                Stub.VIDEO -> Triple("video/mp4", 200, "")
                Stub.AUDIO -> Triple("audio/mpeg", 200, "")
            }
            val headers = mapOf("Access-Control-Allow-Origin" to "*", "Cache-Control" to "no-store")
            return WebResourceResponse(type, "utf-8", code, if (code == 200) "OK" else "Blocked", headers, body.byteInputStream(Charsets.ISO_8859_1))
        }
    }
}
