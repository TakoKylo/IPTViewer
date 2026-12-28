package app.iptviewer.tv.server

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException

/**
 * The files of the server code (settings, playlists, caches; tv/web/node/fs.js). Its "/data" is [root], the
 * app's private folder, and there is no way out of it.
 */
class FileApi(root: File) {
    private val root = root.canonicalFile.apply { mkdirs() }

    fun file(path: String): File {
        val f = File(root, path.removePrefix("/data")).canonicalFile
        if (f != root && !f.path.startsWith(root.path + File.separator)) throw IOException("Not allowed: $path")
        return f
    }

    fun handle(op: String, req: Request, reply: Reply) {
        val file = file(req.param("path")!!)
        try {
            when (op) {
                "read" -> {
                    if (!file.isFile) throw FileNotFoundException()
                    return reply.stream(200, "application/octet-stream").let { out -> file.inputStream().use { it.copyTo(out, 64 * 1024) } }
                }
                "write", "append" -> FileOutputStream(file, op == "append").use { out ->
                    req.body.copyTo(out, 64 * 1024)
                    out.fd.sync() // TVs get unplugged: the new file is really there before the old one is replaced
                }
                "rename" -> {
                    val to = file(req.param("to")!!)
                    if (!file.renameTo(to)) throw if (file.exists()) IOException("Could not rename") else FileNotFoundException()
                }
                "rm" -> file.deleteRecursively()
                "mkdir" -> file.mkdirs()
                "readdir" -> return reply.json(JSONArray(file.list() ?: throw FileNotFoundException()))
                "stat" -> {
                    if (!file.exists()) throw FileNotFoundException()
                    return reply.json(JSONObject().put("size", file.length()).put("mtime", file.lastModified()).put("file", file.isFile))
                }
                else -> return reply.text(400, "Unknown: $op")
            }
            reply.text(200, "")
        } catch (e: FileNotFoundException) {
            // Also thrown when a folder in the path is missing or a file can't be opened.
            reply.text(if (e.message == null || !file.exists()) 404 else 500, e.message ?: "")
        } catch (e: IOException) {
            if (reply.started) throw e
            reply.text(500, e.message ?: "failed")
        }
    }
}
