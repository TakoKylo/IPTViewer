package app.iptviewer.tv.server

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.Closeable
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.concurrent.Executors
import kotlin.concurrent.thread

private val CRLF = "\r\n".toByteArray()

class Request(val method: String, val path: String, private val query: String, val headers: Map<String, String>, val body: InputStream) {
    /** A value from the address (…?name=value). */
    fun param(name: String): String? = query.split('&')
        .firstOrNull { it.startsWith("$name=") }
        ?.let { URLDecoder.decode(it.substring(name.length + 1), "UTF-8") }

    fun text() = body.readBytes().toString(Charsets.UTF_8)
    fun json() = JSONObject(text())
}

/** The answer to a request: [send] when it is all there, [stream] while it is still coming in. */
class Reply(private val out: OutputStream) {
    var started = false
        private set
    private var chunks: Chunks? = null

    fun send(status: Int, type: String, body: ByteArray, headers: Map<String, String> = emptyMap()) {
        head(status, type, headers + ("Content-Length" to body.size.toString()))
        out.write(body)
        out.flush()
    }

    fun text(status: Int, text: String) = send(status, "text/plain; charset=utf-8", text.toByteArray())

    /** A JSON object or list. */
    fun json(value: Any, status: Int = 200) {
        require(value is JSONObject || value is JSONArray)
        send(status, "application/json; charset=utf-8", value.toString().toByteArray())
    }

    /** Whatever is written to the result is sent right away. If the body can't be finished, throw: the browser then knows it was cut off. */
    fun stream(status: Int, type: String, headers: Map<String, String> = emptyMap()): OutputStream {
        head(status, type, headers + ("Transfer-Encoding" to "chunked"))
        return Chunks(out).also { chunks = it }
    }

    private fun head(status: Int, type: String, headers: Map<String, String>) {
        started = true
        val text = StringBuilder("HTTP/1.1 $status ${if (status < 400) "OK" else "Error"}\r\nContent-Type: $type\r\n")
        for ((k, v) in headers) text.append(k).append(": ").append(v).append("\r\n")
        out.write(text.append("\r\n").toString().toByteArray(Charsets.ISO_8859_1))
    }

    internal fun finish() {
        chunks?.end()
        out.flush()
    }

    private class Chunks(private val out: OutputStream) : OutputStream() {
        override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)

        override fun write(b: ByteArray, off: Int, len: Int) {
            if (len == 0) return
            out.write("${Integer.toHexString(len)}\r\n".toByteArray())
            out.write(b, off, len)
            out.write(CRLF)
            out.flush()
        }

        override fun flush() = out.flush()
        fun end() = out.write("0\r\n\r\n".toByteArray())
    }
}

/**
 * A small web server on this TV only (127.x.x.x): it gives the interface its files and does what a web page can't
 * do itself (see Api.kt). [addresses] are several addresses of the TV itself, all answered the same way.
 */
class LocalServer(private val addresses: List<String>, private val handler: (Request, Reply) -> Unit) : Closeable {
    var port = 0
        private set
    private val sockets = mutableListOf<ServerSocket>()
    private val workers = Executors.newCachedThreadPool { r -> Thread(r, "local-server").apply { isDaemon = true } }

    /** Uses [preferred] or, when another app has it, the next free one. (The same port each time keeps the interface's saved data.) */
    fun start(preferred: Int): LocalServer {
        for (p in preferred..preferred + 20) {
            try {
                for (a in addresses) {
                    val s = ServerSocket()
                    sockets += s
                    s.reuseAddress = true
                    s.bind(InetSocketAddress(InetAddress.getByName(a), if (p == 0) sockets[0].localPort.coerceAtLeast(0) else p), 64)
                }
                port = sockets[0].localPort
                sockets.forEach(::accept)
                return this
            } catch (e: IOException) {
                sockets.forEach { it.close() }
                sockets.clear()
                if (p == preferred + 20) throw e
            }
        }
        error("unreachable")
    }

    override fun close() {
        sockets.forEach { it.close() }
        workers.shutdownNow()
    }

    private fun accept(server: ServerSocket) {
        thread(isDaemon = true, name = "local-server-accept") {
            while (!server.isClosed) {
                val socket = try {
                    server.accept()
                } catch (_: IOException) {
                    continue
                }
                workers.execute { socket.use(::serve) }
            }
        }
    }

    private fun serve(socket: Socket) {
        try {
            socket.tcpNoDelay = true
            socket.soTimeout = 120_000 // an unused connection is closed after a while
            val input = BufferedInputStream(socket.getInputStream(), 16 * 1024)
            val output = BufferedOutputStream(socket.getOutputStream(), 64 * 1024)
            while (true) {
                val request = read(input) ?: return
                val reply = Reply(output)
                try {
                    handler(request, reply)
                } catch (e: Exception) {
                    if (reply.started) return // cut off
                    reply.json(JSONObject().put("error", e.message ?: e.javaClass.simpleName), 500)
                }
                // What is left of a body nobody read would be taken for the next request.
                request.body.skipAll()
                reply.finish()
            }
        } catch (_: IOException) {
            // The page closed the connection.
        }
    }

    private fun read(input: InputStream): Request? {
        val first = line(input) ?: return null
        val (method, target) = first.split(' ')
        val headers = HashMap<String, String>()
        while (true) {
            val l = line(input) ?: return null
            if (l.isEmpty()) break
            val i = l.indexOf(':')
            if (i > 0) headers[l.substring(0, i).lowercase()] = l.substring(i + 1).trim()
        }
        val path = target.substringBefore('?')
        val length = headers["content-length"]?.toLongOrNull() ?: 0
        return Request(method, URLDecoder.decode(path.replace("+", "%2B"), "UTF-8"), target.substringAfter('?', ""), headers, Limited(input, length))
    }

    private fun line(input: InputStream): String? {
        val b = StringBuilder()
        while (true) {
            val c = input.read()
            if (c < 0) return null
            if (c == '\n'.code) return b.removeSuffix("\r").toString()
            if (b.length > 64 * 1024) throw IOException("Header too long")
            b.append(c.toChar())
        }
    }

    /** The next [left] bytes of a connection that stays open after them. */
    private class Limited(private val input: InputStream, private var left: Long) : InputStream() {
        override fun read(): Int {
            val b = ByteArray(1)
            return if (read(b, 0, 1) < 0) -1 else b[0].toInt() and 0xff
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (left <= 0) return -1
            val n = input.read(b, off, minOf(len.toLong(), left).toInt())
            if (n < 0) throw EOFException()
            left -= n
            return n
        }

        override fun available() = minOf(input.available().toLong(), left).toInt()
    }

    private fun InputStream.skipAll() {
        val b = ByteArray(8192)
        while (read(b) >= 0) Unit
    }
}
