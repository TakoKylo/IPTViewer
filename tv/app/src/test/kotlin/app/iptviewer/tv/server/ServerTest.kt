package app.iptviewer.tv.server

import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import okhttp3.Request.Builder
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.Buffer
import okio.GzipSink
import okio.buffer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.BufferedInputStream
import java.net.ServerSocket
import java.net.Socket

/** The TV app's own server, as the interface uses it. */
class ServerTest {
    @get:Rule val folder = TemporaryFolder()
    private lateinit var api: Api
    private val provider = MockWebServer()
    private val http = OkHttpClient()

    @Before fun start() {
        api = Api(object : Tv {
            override fun asset(path: String) = if (path == "index.html") "<html>".toByteArray() else null
            override val build = "1"
            override val version = "1.2.3"
            override fun info() = JSONObject()
            override val hasVlc = false
            override fun openInVlc(url: String, userAgent: String, title: String) = Unit
        }, folder.newFolder("data"), preferredPort = 0)
        provider.start()
    }

    @After fun stop() {
        api.close()
        provider.close()
    }

    private fun ask(path: String, body: String? = null, vararg headers: Pair<String, String>, address: String = api.origin, cookie: String = api.secret): Response =
        http.newCall(Builder().url(address + path).header("Cookie", "iptviewer=$cookie").apply { headers.forEach { header(it.first, it.second) } }.apply { if (body != null) post(body.toRequestBody()) }.build()).execute()

    private fun relay(url: String, key: String = api.secret, origin: String = api.origin, more: JSONObject.() -> Unit = {}): Response =
        ask("/native/http", JSONObject().put("key", key).put("id", "x").put("url", url).put("headers", JSONObject().put("User-Agent", "TV")).apply(more).toString(), "Origin" to origin, address = "http://127.0.0.2:${api.port}", cookie = "")

    @Test fun `only the interface gets in`() {
        assertEquals("<html>", ask("/").body.string())
        assertEquals(403, ask("/", cookie = "").code)
        assertEquals(403, ask("/", cookie = "0".repeat(48)).code)
        assertEquals("a website that asks", 403, ask("/", null, "Sec-Fetch-Site" to "cross-site").code)
        assertEquals("a website whose name points here", 403, ask("/", null, "Host" to "evil.com:${api.port}").code)
        assertEquals(404, ask("/nothing.js").code)
        assertEquals(304, ask("/", null, "If-None-Match" to "\"1\"").code)
        assertEquals(403, relay("${provider.url("/")}", key = "wrong").code)
        assertEquals(403, relay("${provider.url("/")}", origin = "https://evil.com").code)
        assertEquals("nothing went out", 0, provider.requestCount)
    }

    @Test fun `files, and no way out of the app's folder`() {
        fun fs(op: String, path: String, body: String = "", to: String = "") = ask("/native/fs/$op?path=$path&to=$to", body)
        assertEquals(200, fs("mkdir", "/data/cache/a").code)
        fs("write", "/data/cache/a/b.json", "Çok ")
        fs("append", "/data/cache/a/b.json", "güzel")
        assertEquals("Çok güzel", fs("read", "/data/cache/a/b.json").body.string())
        assertEquals(11, JSONObject(fs("stat", "/data/cache/a/b.json").body.string()).getInt("size"))
        assertEquals(200, fs("rename", "/data/cache/a/b.json", to = "/data/c.json").code)
        assertEquals("[\"a\"]", fs("readdir", "/data/cache").body.string())
        for (op in listOf("read", "stat", "readdir", "rename")) assertEquals(op, 404, fs(op, "/data/none", to = "/data/x").code)
        fs("rm", "/data/cache")
        assertEquals(404, fs("stat", "/data/cache/a").code)

        val outside = folder.newFile("secret").apply { writeText("!") }
        assertEquals(500, fs("read", "/data/../secret").code)
        assertEquals(500, fs("read", "/data/x/%2e%2e/%2e%2e/secret").code)
        assertEquals(500, fs("write", "/data/../secret", "x").code)
        assertEquals("!", outside.readText())
    }

    @Test fun `requests to the outside`() {
        val zipped = Buffer().also { b -> GzipSink(b).buffer().use { it.writeUtf8("<tv/>") } }
        provider.enqueue(MockResponse.Builder().code(200).addHeader("X-A", "1").addHeader("X-A", "2").body(zipped).build())
        provider.enqueue(MockResponse.Builder().code(302).addHeader("Location", "/next").build())
        val (head, body) = relay("${provider.url("/guide.xml.gz")}").body.string().split('\n')
        assertEquals("unpacked", "<tv/>", body)
        assertEquals(200, JSONObject(head).getInt("status"))
        assertEquals("1, 2", JSONObject(head).getJSONObject("headers").getString("x-a"))
        assertEquals("TV", provider.takeRequest().headers["User-Agent"])
        assertEquals("the server code follows redirects itself", 302, JSONObject(relay("${provider.url("/")}").body.string()).getInt("status"))

        // A name and password in the address.
        provider.enqueue(MockResponse())
        provider.takeRequest()
        relay("${provider.url("/")}".replace("http://", "http://me:pass@")).close()
        assertEquals("Basic bWU6cGFzcw==", provider.takeRequest().headers["Authorization"])

        val nobody = ServerSocket(0).use { it.localPort }
        assertEquals("ECONNREFUSED", JSONObject(relay("http://127.0.0.1:$nobody/").body.string()).getString("code"))
        assertEquals("EINVAL", JSONObject(relay("ftp://x/").body.string()).getString("code"))
    }

    @Test fun `a channel uses one connection, from opening to playing`() {
        val packet = ByteArray(188) { 7 }.also { it[0] = 0x47 }
        provider.enqueue(MockResponse.Builder().body(Buffer().write(ByteArray(30) { 9 }).apply { repeat(20) { write(packet) } }).build())
        relay("${provider.url("/live.ts")}") { put("park", true) }.close()
        assertEquals("ts", type("${provider.url("/live.ts")}"))
        val x = api.streams.take("x")!!
        assertEquals("starts with a whole packet", 0x47.toByte(), x.body.readByte())
        assertEquals("TV", x.userAgent)
        x.close()
        assertNull("only once", api.streams.take("x"))
        assertEquals(1, provider.requestCount)
    }

    @Test fun `what a channel sends`() {
        val url = "${provider.url("/list.m3u8")}"
        for ((body, what) in listOf("\uFEFF\n#EXTM3U\n#EXT-X-TARGETDURATION:4\npart.ts\n" to "hls", "FLV".padEnd(2000) to "flv", "" to "empty")) {
            provider.enqueue(MockResponse(body = body))
            relay(url) { put("park", true) }.close()
            assertEquals(what, type(url))
        }
        provider.enqueue(MockResponse(body = "#EXTM3U\npart.ts\n"))
        relay(url) { put("park", true) }.close()
        type(url)
        val list = ask("/api/proxy?url=${java.net.URLEncoder.encode(url, "UTF-8")}&ua=TV").body.string()
        assertTrue(list, list.contains("/api/proxy?url=${java.net.URLEncoder.encode("${provider.url("/part.ts")}", "UTF-8")}&ua=TV"))
        assertEquals("the playlist that was already there", 4, provider.requestCount)
    }

    private fun type(url: String) = JSONObject(ask("/native/sniff", JSONObject().put("id", "x").put("url", url).toString()).body.string()).getString("type")

    @Test fun `addresses in playlists`() {
        val list = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXT-X-MAP:URI=\"/init.mp4\"\n\nhttps://cdn.com/1.ts?a=b&c=d\n../2.ts"
        fun local(url: String) = "/api/proxy?url=${java.net.URLEncoder.encode(url, "UTF-8")}&ua=a+b%2F1"
        assertEquals(
            listOf("#EXTM3U", "#EXT-X-KEY:METHOD=AES-128,URI=\"${local("http://x.com/live/key.bin")}\"", "#EXT-X-MAP:URI=\"${local("http://x.com/init.mp4")}\"", "", local("https://cdn.com/1.ts?a=b&c=d"), local("http://x.com/2.ts")),
            Streams.rewrite(list, "http://x.com/live/list.m3u8", "a b/1").lines(),
        )
    }

    @Test fun `where the first packet starts`() {
        fun stream(garbage: Int) = ByteArray(garbage) { 1 } + ByteArray(188).also { it[0] = 0x47 } + ByteArray(188).also { it[0] = 0x47 }
        for (n in listOf(0, 1, 100, 187)) assertEquals(n, Streams.syncOffset(stream(n)))
        assertEquals("a 0x47 inside the garbage", 20, Streams.syncOffset(stream(20).also { it[5] = 0x47 }))
        assertEquals(0, Streams.syncOffset(ByteArray(400)))
    }

    @Test fun `a connection goes on after a body nobody read`() {
        val server = LocalServer(listOf("127.0.0.1")) { q, reply ->
            when (q.path) {
                "/ignore" -> reply.text(200, "ignored")
                "/stream" -> reply.stream(200, "text/plain").run { write("ab".toByteArray()); write("cd".toByteArray()) }
                else -> error("broken")
            }
        }.start(0)
        Socket("127.0.0.1", server.port).use { s ->
            s.soTimeout = 5000
            s.getOutputStream().write("POST /ignore HTTP/1.1\r\nContent-Length: 5\r\n\r\nGET /GET /stream HTTP/1.1\r\n\r\nGET /error HTTP/1.1\r\n\r\n".toByteArray())
            val answer = StringBuilder()
            val input = BufferedInputStream(s.getInputStream())
            while (!answer.contains("broken")) answer.append(input.read().also { check(it >= 0) { answer } }.toChar())
            assertTrue("$answer", answer.contains("ignored") && answer.contains("2\r\nab\r\n2\r\ncd\r\n0\r\n\r\n") && answer.contains("HTTP/1.1 500"))
        }
        server.close()
    }
}
