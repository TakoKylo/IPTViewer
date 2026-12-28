package app.iptviewer.tv.server

import android.net.Uri
import org.json.JSONObject
import java.io.Closeable
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom

/** What the server needs from the Android side. */
interface Tv {
    /** A file of the interface ("index.html", "js/main.js", …), or null. */
    fun asset(path: String): ByteArray?

    /** Changes with every version of the app: the browser may keep the interface's files until then. */
    val build: String
    val version: String

    /** More for window.IPTV_INFO (tv/web/js/boot.js). */
    fun info(): JSONObject
    val hasVlc: Boolean
    fun openInVlc(url: String, userAgent: String, title: String)
}

/**
 * The TV app's own server, for the interface only. It hands out the interface's files, and does for the server
 * code (which runs in the page, in a worker) what a web page can't do itself: files, requests to providers.
 */
class Api(private val tv: Tv, data: File, preferredPort: Int = 8732) : Closeable {
    private val files = FileApi(data)
    val upstream = Upstream()
    val streams = Streams(upstream)

    // Other apps on the TV can reach 127.0.0.1 too. Only the interface knows this secret: it is in a cookie that
    // websites and scripts can't read (MainActivity sets it), and in the requests to the other addresses.
    val secret = ByteArray(24).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
    private val server = LocalServer(listOf(MAIN) + RELAYS, ::handle).start(preferredPort)

    val port get() = server.port
    val origin get() = "http://$MAIN:$port"

    /** A file the server code knows as [path] ("/data/…"). */
    fun file(path: String) = files.file(path)

    /** An address of this server, under any of the names it can be reached by. Websites get nothing from those. */
    fun isOwn(url: Uri): Boolean {
        val host = url.host?.trim('[', ']')?.lowercase() ?: return false
        return url.port == port && (host.startsWith("127.") || host == "localhost" || host.endsWith(".localhost") || host == "::1" || host == "0.0.0.0")
    }

    override fun close() = server.close()

    private fun handle(q: Request, reply: Reply) {
        val host = q.headers["host"] ?: ""
        if (host != "$MAIN:$port") return relay(q, reply, host)
        val site = q.headers["sec-fetch-site"]
        if (!same(cookie(q), secret) || (site != null && site != "same-origin" && site != "none")) return reply.text(403, "Forbidden")
        when (val path = q.path) {
            "/native/info" -> reply.json(info().put("key", secret).put("relays", org.json.JSONArray(RELAYS.map { "http://$it:$port" })))
            "/native/info.js" -> reply.send(200, "text/javascript; charset=utf-8", "window.IPTV_INFO = ${info()};".toByteArray(), NO_STORE)
            "/native/vlc" -> if (q.method == "GET") reply.text(200, tv.hasVlc.toString()) else {
                val b = q.json()
                tv.openInVlc(b.getString("url"), b.getString("ua"), b.getString("title"))
                reply.json(JSONObject().put("ok", true))
            }
            "/native/cancel" -> {
                upstream.cancel(q.text())
                reply.text(200, "")
            }
            "/native/sniff" -> {
                val b = q.json()
                reply.json(JSONObject().put("type", streams.sniff(b.getString("id"), b.getString("url"))))
            }
            "/api/proxy" -> streams.proxy(q.param("url")!!, q.param("ua") ?: "", q.headers["range"], reply)
            else -> when {
                path.startsWith("/native/fs/") -> files.handle(path.removePrefix("/native/fs/"), q, reply)
                path.startsWith("/api/parked/") -> streams.sendParked(path.removePrefix("/api/parked/"), reply)
                else -> asset(q, path, reply)
            }
        }
    }

    /** Outside requests of the server code. They come over other addresses of this TV (see tv/web/node/http.js). */
    private fun relay(q: Request, reply: Reply, host: String) {
        if (RELAYS.none { host == "$it:$port" } || q.path != "/native/http" || q.headers["origin"] != origin) return reply.text(403, "Forbidden")
        val b = q.json()
        if (!same(b.optString("key"), secret)) return reply.text(403, "Forbidden")
        upstream.relay(b, reply, mapOf("Access-Control-Allow-Origin" to origin, "Cache-Control" to "no-store"))
    }

    private fun info() = tv.info().put("version", tv.version)

    private fun asset(q: Request, path: String, reply: Reply) {
        val tag = "\"${tv.build}\""
        val headers = mapOf("Cache-Control" to "no-cache", "ETag" to tag)
        if (q.headers["if-none-match"] == tag) return reply.send(304, "text/plain", ByteArray(0), headers)
        val name = if (path == "/") "index.html" else path.removePrefix("/")
        val body = tv.asset(name) ?: return reply.text(404, "Not found")
        reply.send(200, TYPES[name.substringAfterLast('.')] ?: "application/octet-stream", body, headers)
    }

    private fun cookie(q: Request) = q.headers["cookie"]?.split(';')?.map { it.trim() }?.firstOrNull { it.startsWith("$COOKIE=") }?.substringAfter('=') ?: ""
    private fun same(a: String, b: String) = MessageDigest.isEqual(a.toByteArray(), b.toByteArray())

    companion object {
        const val COOKIE = "iptviewer"
        private const val MAIN = "127.0.0.1"
        private val RELAYS = listOf("127.0.0.2", "127.0.0.3", "127.0.0.4")
        private val NO_STORE = mapOf("Cache-Control" to "no-store")
        private val TYPES = mapOf(
            "html" to "text/html; charset=utf-8", "js" to "text/javascript; charset=utf-8", "css" to "text/css; charset=utf-8",
            "svg" to "image/svg+xml", "png" to "image/png", "ico" to "image/x-icon", "json" to "application/json", "woff2" to "font/woff2",
        )
    }
}
