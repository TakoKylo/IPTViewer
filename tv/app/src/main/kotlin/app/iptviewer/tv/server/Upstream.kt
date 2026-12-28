package app.iptviewer.tv.server

import okhttp3.Call
import okhttp3.ConnectionSpec
import okhttp3.Credentials
import okhttp3.Headers
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSource
import org.json.JSONObject
import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import java.util.zip.InflaterInputStream
import javax.net.ssl.SSLException
import javax.net.ssl.SSLPeerUnverifiedException

/** One request to a provider or website, from asking until its last byte. [cancel] works from any thread, at any time. */
class Exchange(val id: String, val url: String, val userAgent: String, private val call: Call, private val gone: (Exchange) -> Unit) : Closeable {
    lateinit var response: Response
        private set
    val body: BufferedSource get() = response.body.source()

    /** Asks, and waits for the status and headers. */
    fun start(): Response = call.execute().also { response = it }

    fun cancel() {
        call.cancel()
        gone(this)
    }

    override fun close() = cancel()
}

/** Requests to the outside, for the server code (tv/web/node/http.js) and for the player. */
class Upstream {
    private val open = ConcurrentHashMap<String, Exchange>()

    // As close to what the PC app does as possible: HTTP/1.1 (one connection per stream, closed when it stops),
    // any server a PC reaches. The server code follows redirects itself.
    private val client = OkHttpClient.Builder()
        .protocols(listOf(Protocol.HTTP_1_1))
        .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS, ConnectionSpec.COMPATIBLE_TLS, ConnectionSpec.CLEARTEXT))
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .addInterceptor(::login)
        .build()

    /** For the player: follows redirects, and gives up sooner on a connection that went quiet. */
    val media: OkHttpClient = client.newBuilder()
        .followRedirects(true)
        .followSslRedirects(true)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    /** http://name:password@server/… : OkHttp leaves the login out by itself. */
    private fun login(chain: Interceptor.Chain): Response {
        val r = chain.request()
        if (r.url.username.isEmpty() || r.header("Authorization") != null) return chain.proceed(r)
        return chain.proceed(r.newBuilder().header("Authorization", Credentials.basic(r.url.username, r.url.password)).build())
    }

    fun exchange(id: String, url: String, method: String = "GET", headers: Map<String, String> = emptyMap(), body: String? = null): Exchange {
        val h = Headers.Builder()
        var agent = ""
        for ((k, v) in headers) {
            if (k.equals("content-length", ignoreCase = true)) continue
            if (k.equals("user-agent", ignoreCase = true)) agent = v
            h.addUnsafeNonAscii(k, v)
        }
        if (agent.isEmpty()) h.set("User-Agent", "") // not OkHttp's name; the PC app sends none either
        val request = okhttp3.Request.Builder().url(url).headers(h.build())
            .method(method, body?.toByteArray()?.toRequestBody() ?: if (method == "POST") ByteArray(0).toRequestBody() else null)
            .build()
        return Exchange(id, url, agent, client.newCall(request)) { open.remove(it.id, it) }.also { open[id] = it }
    }

    fun find(id: String) = open[id]
    fun cancel(id: String) = open[id]?.cancel()

    /** POST /native/http. What it sends is described in tv/web/node/http.js. */
    fun relay(q: JSONObject, reply: Reply, headers: Map<String, String>) {
        val park = q.optBoolean("park")
        val names = q.getJSONObject("headers")
        val x = try {
            exchange(
                q.getString("id"), q.getString("url"), q.optString("method", "GET"),
                names.keys().asSequence().associateWith { names.getString(it) } + if (park) mapOf("Accept-Encoding" to "identity") else emptyMap(),
                if (q.isNull("body")) null else q.getString("body"),
            )
        } catch (e: IllegalArgumentException) {
            return failed(reply, headers, "EINVAL", e.message ?: "Bad address")
        }
        val r = try {
            x.start()
        } catch (e: IOException) {
            x.close()
            return failed(reply, headers, codeOf(e), messages(e).first())
        }
        val answer = JSONObject()
        for (name in r.headers.names()) answer.put(name.lowercase(), r.headers.values(name).joinToString(", "))
        val first = JSONObject().put("status", r.code).put("headers", answer).toString() + "\n"
        if (park) return reply.send(200, TYPE, first.toByteArray(), headers) // stays open: see Streams
        x.use {
            val out = reply.stream(200, TYPE, headers)
            out.write(first.toByteArray())
            decoded(r).copyTo(out, 64 * 1024)
        }
    }

    private fun failed(reply: Reply, headers: Map<String, String>, code: String, message: String) =
        reply.send(200, TYPE, (JSONObject().put("code", code).put("message", message).toString() + "\n").toByteArray(), headers)

    /** Guides are often gzip files (xmltv.xml.gz): unpacked here, which is a lot faster than in the page. */
    private fun decoded(r: Response): InputStream {
        val s = r.body.source()
        val packed = s.request(2) && s.buffer[0] == 0x1f.toByte() && s.buffer[1] == 0x8b.toByte()
        return when {
            packed -> GZIPInputStream(s.inputStream(), 64 * 1024)
            r.header("Content-Encoding").equals("deflate", ignoreCase = true) -> InflaterInputStream(s.inputStream())
            else -> s.inputStream()
        }
    }

    companion object {
        private const val TYPE = "application/octet-stream"

        private fun causes(e: Throwable) = generateSequence(e) { it.cause }.take(8).flatMap { listOf(it) + it.suppressed }
        private fun messages(e: Throwable) = causes(e).mapNotNull { it.message }.ifEmpty { sequenceOf(e.javaClass.simpleName) }

        /** The name Node has for this problem; http.js turns it into a message for the user. */
        fun codeOf(e: Throwable): String {
            val all = causes(e).toList()
            val text = messages(e).joinToString(" ")
            fun says(vararg words: String) = words.any { text.contains(it, ignoreCase = true) }
            return when {
                all.any { it is UnknownHostException } -> "ENOTFOUND"
                all.any { it is CertificateException || it is SSLPeerUnverifiedException } -> "CERT_ERROR"
                says("ECONNREFUSED", "Connection refused") -> "ECONNREFUSED"
                says("ECONNRESET", "Connection reset", "EPIPE", "Broken pipe", "unexpected end of stream", "Socket closed", "connection abort") -> "ECONNRESET"
                all.any { it is SocketTimeoutException } || says("ETIMEDOUT", "timed out") -> "ETIMEDOUT"
                all.any { it is SSLException } -> "SSL_ERROR"
                all.any { it is NoRouteToHostException } || says("EHOSTUNREACH", "ENETUNREACH") -> "EHOSTUNREACH"
                all.any { it is ConnectException } -> "ECONNREFUSED"
                else -> "EFAILED"
            }
        }
    }
}
