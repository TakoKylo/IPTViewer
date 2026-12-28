package app.iptviewer.tv.adblock

import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The Web section's ad blocker. It uses the filter lists the PC app's is built from, keeps them in [folder] and
 * gets new ones every week. Nothing is loaded before the Web section is opened for the first time.
 */
class Blocker(private val folder: File, private val http: OkHttpClient) {
    @Volatile private var rules: Rules? = null
    @Volatile private var updated = 0L
    @Volatile private var error: String? = null
    @Volatile private var loading = false
    @Volatile private var started = 0L
    private val first = CountDownLatch(1)
    private val worker = Executors.newSingleThreadScheduledExecutor { Thread(it, "adblock").apply { isDaemon = true } }

    /** For the interface: whether the lists are ready, and from when they are. */
    fun status(): JSONObject = JSONObject()
        .put("ready", rules != null).put("loading", loading).put("error", error ?: JSONObject.NULL).put("updated", updated)

    @Synchronized
    fun start() {
        if (started != 0L) return
        started = System.nanoTime()
        loading = true
        worker.scheduleWithFixedDelay({ load(false) }, 0, 12, TimeUnit.HOURS)
    }

    /** New lists now, whatever their age. */
    fun refresh(done: (JSONObject) -> Unit) {
        start()
        worker.execute {
            load(true)
            done(status())
        }
    }

    /** The rules. When they are still being read, right after the start, a page can [wait] for them a little. */
    fun rules(wait: Boolean = false): Rules? {
        if (rules == null && wait) first.await(started + PATIENCE - System.nanoTime(), TimeUnit.NANOSECONDS)
        return rules
    }

    private fun load(force: Boolean) {
        loading = true
        try {
            val stamp = File(folder, "updated")
            if (rules == null && File(folder, LISTS[0].substringAfterLast('/')).isFile) {
                read()
                updated = stamp.lastModified()
            }
            if (force || rules == null || System.currentTimeMillis() - updated > MAX_AGE) {
                download()
                stamp.writeText("")
                read()
                updated = stamp.lastModified()
            }
            error = null
        } catch (e: Exception) {
            Log.w("IPTViewer", "Filter lists", e)
            error = if (e is IOException) "no connection to the filter lists" else e.toString()
        } finally {
            loading = false
            first.countDown()
        }
    }

    private fun read() {
        val since = System.nanoTime()
        val files = LISTS.map { File(folder, it.substringAfterLast('/')) }.filter(File::isFile)
        rules = Rules(files.map { f -> f.readLines().asSequence() }).also {
            Log.i("IPTViewer", "Ad blocker: ${it.size} filters read in ${(System.nanoTime() - since) / 1_000_000} ms")
        }
    }

    private fun download() {
        folder.mkdirs()
        val pool = Executors.newFixedThreadPool(4)
        try {
            LISTS.map { url -> pool.submit { get(url) } }.forEach {
                try {
                    it.get()
                } catch (e: java.util.concurrent.ExecutionException) {
                    throw e.cause ?: e
                }
            }
        } finally {
            pool.shutdownNow()
        }
    }

    private fun get(url: String) {
        http.newCall(Request.Builder().url(url).build()).execute().use { r ->
            if (!r.isSuccessful) throw IOException("HTTP ${r.code} for $url")
            val file = File(folder, url.substringAfterLast('/'))
            val part = File(folder, "${file.name}.part")
            part.outputStream().use { r.body.byteStream().copyTo(it) }
            if (!part.renameTo(file)) throw IOException("Could not save $file")
        }
    }

    private companion object {
        const val MAX_AGE = 7 * 86_400_000L
        const val PATIENCE = 5_000_000_000L // after the start, not for each request
        private const val FROM = "https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets"

        /** What "ads and tracking" is in the PC app's engine (@ghostery/adblocker): EasyList, EasyPrivacy, Peter Lowe's and uBlock Origin's. */
        val LISTS = listOf(
            "$FROM/easylist/easylist.txt", "$FROM/easylist/easyprivacy.txt", "$FROM/peter-lowe/serverlist.txt",
            "$FROM/ublock-origin/filters.txt", "$FROM/ublock-origin/filters-2020.txt", "$FROM/ublock-origin/filters-2021.txt",
            "$FROM/ublock-origin/filters-2022.txt", "$FROM/ublock-origin/filters-2023.txt", "$FROM/ublock-origin/filters-2024.txt",
            "$FROM/ublock-origin/badware.txt", "$FROM/ublock-origin/privacy.txt", "$FROM/ublock-origin/quick-fixes.txt",
            "$FROM/ublock-origin/resource-abuse.txt", "$FROM/ublock-origin/unbreak.txt",
        )
    }
}
