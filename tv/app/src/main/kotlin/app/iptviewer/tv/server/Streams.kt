package app.iptviewer.tv.server

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** An HLS playlist that was already fetched to see what the channel sends. [url] is where it came from in the end. */
class Playlist(val url: String, val text: String, private val until: Long) {
    val fresh get() = System.currentTimeMillis() < until
}

/**
 * Channels between opening and playing. The server code opens a channel's address (tv/web/lib/stream.js) and
 * [sniff] finds out what the provider sends. The connection then waits here until the player takes it over with
 * [take], so a channel only ever uses one connection to the provider.
 */
class Streams(private val upstream: Upstream) {
    private val timer = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "streams").apply { isDaemon = true } }
    private val parked = ConcurrentHashMap<String, Exchange>()
    private val playlists = ConcurrentHashMap<String, Playlist>()

    /** POST /native/sniff { id, url } → { type }: hls, ts or flv, or what went wrong: silent, dropped or empty. */
    fun sniff(id: String, url: String): String {
        val x = upstream.find(id) ?: return "dropped"
        val late = AtomicBoolean()
        val timeout = timer.schedule({
            late.set(true)
            x.cancel()
        }, SNIFF_SECONDS, TimeUnit.SECONDS)
        try {
            val body = x.body
            body.request(MIN_BYTES)
            timeout.cancel(false)
            val start = body.peek().readUtf8(minOf(body.buffer.size, 32)).trimStart('\uFEFF', ' ', '\t', '\r', '\n')
            if (start.startsWith("#EXTM3U")) {
                body.request(MAX_PLAYLIST)
                playlists[url] = Playlist(x.url, body.readUtf8(minOf(body.buffer.size, MAX_PLAYLIST)), System.currentTimeMillis() + 10_000)
                timer.schedule({ playlists.remove(url) }, 15, TimeUnit.SECONDS)
                x.close()
                return "hls"
            }
            if (body.exhausted()) {
                x.close()
                return "empty"
            }
            parked[id] = x
            timer.schedule({ if (parked.remove(id, x)) x.close() }, PARK_SECONDS, TimeUnit.SECONDS)
            if (start.startsWith("FLV")) return "flv"
            body.skip(syncOffset(body.buffer.snapshot(minOf(body.buffer.size, 400).toInt()).toByteArray()).toLong())
            return "ts"
        } catch (_: IOException) {
            x.close()
            return if (late.get()) "silent" else "dropped"
        } finally {
            timeout.cancel(false)
        }
    }

    /** The open connection of a parked channel (once; null when it waited too long). Closing it is up to the caller. */
    fun take(id: String): Exchange? = parked.remove(id)

    /** The playlist [sniff] already fetched for this address (once). */
    fun playlist(url: String): Playlist? = playlists.remove(url)?.takeIf { it.fresh }

    // ---------------------------------------------------------------- for the browser's own player (sharing in Watch together)

    /** GET /api/parked/<id> */
    fun sendParked(id: String, reply: Reply) {
        val x = take(id) ?: return reply.text(410, "Stream expired, please retry")
        x.use {
            val type = if (it.body.peek().readUtf8(minOf(it.body.buffer.size, 3)) == "FLV") "video/x-flv" else "video/mp2t"
            it.body.inputStream().copyTo(reply.stream(200, type, NO_STORE), 64 * 1024)
        }
    }

    /** GET /api/proxy?url=…&ua=… : passes a playlist or a piece of video on. Addresses in playlists are pointed back here. */
    fun proxy(url: String, ua: String, range: String?, reply: Reply) {
        playlist(url)?.let { return reply.send(200, HLS, rewrite(it.text, it.url, ua).toByteArray(), NO_STORE) }
        val request = okhttp3.Request.Builder().url(url).header("User-Agent", ua).header("Accept-Encoding", "identity")
            .apply { if (range != null) header("Range", range) }.build()
        val r = try {
            upstream.media.newCall(request).execute()
        } catch (e: IOException) {
            return reply.text(502, e.message ?: "failed")
        }
        r.use {
            val type = r.header("Content-Type") ?: "application/octet-stream"
            if (r.isSuccessful && (type.contains("mpegurl", ignoreCase = true) || r.request.url.encodedPath.contains(".m3u"))) {
                val text = r.body.string()
                val out = if (text.trimStart('\uFEFF', ' ', '\r', '\n').startsWith("#EXTM3U")) rewrite(text, r.request.url.toString(), ua) else text
                return reply.send(200, HLS, out.toByteArray(), NO_STORE)
            }
            val headers = NO_STORE.toMutableMap()
            for (name in listOf("Content-Range", "Accept-Ranges")) r.header(name)?.let { headers[name] = it }
            r.body.byteStream().copyTo(reply.stream(r.code, type, headers), 64 * 1024)
        }
    }

    companion object {
        private const val MIN_BYTES = 1024L
        private const val MAX_PLAYLIST = 8L * 1024 * 1024
        private const val SNIFF_SECONDS = 12L
        private const val PARK_SECONDS = 20L
        private const val HLS = "application/vnd.apple.mpegurl"
        private val NO_STORE = mapOf("Cache-Control" to "no-store")

        /** Where the first whole MPEG-TS packet starts (each is 188 bytes and begins with 0x47). */
        fun syncOffset(b: ByteArray): Int {
            for (i in 0 until minOf(188, b.size)) {
                if (b[i] == 0x47.toByte() && (i + 188 >= b.size || b[i + 188] == 0x47.toByte())) return i
            }
            return 0
        }

        fun rewrite(text: String, base: String, ua: String): String {
            val from = base.toHttpUrlOrNull()
            fun local(u: String): String? = from?.resolve(u)?.let { "/api/proxy?url=${enc(it)}&ua=${URLEncoder.encode(ua, "UTF-8")}" }
            return text.lines().joinToString("\n") { line ->
                val t = line.trim()
                when {
                    t.isEmpty() -> line
                    t.startsWith("#") -> URI.replace(line) { m -> local(m.groupValues[1])?.let { "URI=\"$it\"" } ?: m.value }
                    else -> local(t) ?: line
                }
            }
        }

        private fun enc(u: HttpUrl) = URLEncoder.encode(u.toString(), "UTF-8")
        private val URI = Regex("URI=\"([^\"]+)\"")
    }
}
