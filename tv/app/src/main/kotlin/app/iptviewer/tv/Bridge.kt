package app.iptviewer.tv

import android.annotation.SuppressLint
import android.util.Log
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import org.json.JSONArray
import org.json.JSONObject

/** Answers a call later: with a result, or with [fail]. */
class Answer(private val send: (JSONObject) -> Unit) {
    fun done(result: Any? = null) = send(JSONObject().put("result", result ?: JSONObject.NULL))
    fun fail(message: String) = send(JSONObject().put("error", message))
}

/**
 * Messages between the interface and the app: window.native in tv/web/js/boot.js. Only the interface's own page
 * gets this connection, never a website.
 */
@SuppressLint("RequiresFeature") // MainActivity checks that the WebView is new enough
class Bridge(ui: WebView, origin: String) {
    private val calls = HashMap<String, (JSONArray, Answer) -> Unit>()
    private var page: JavaScriptReplyProxy? = null

    init {
        WebViewCompat.addWebMessageListener(ui, "iptvNative", setOf(origin)) { _, message, _, mainFrame, reply ->
            if (mainFrame) receive(JSONObject(message.data!!), reply)
        }
    }

    /** The interface calls [name] and gets what [fn] returns. */
    fun on(name: String, fn: (JSONArray) -> Any?) = later(name) { args, answer -> answer.done(fn(args).takeIf { it != Unit }) }

    /** The interface calls [name]; the answer may come later. */
    fun later(name: String, fn: (JSONArray, Answer) -> Unit) {
        calls[name] = fn
    }

    /** Tells the interface that something happened (window.native.on). */
    fun emit(event: String, data: Any? = null) {
        page?.postMessage(JSONObject().put("event", event).put("data", data ?: JSONObject.NULL).toString())
    }

    private fun receive(m: JSONObject, reply: JavaScriptReplyProxy) {
        page = reply
        val name = m.getString("name")
        val id = m.optInt("id")
        val answer = Answer { if (id != 0) reply.postMessage(it.put("id", id).toString()) }
        val fn = calls[name] ?: return answer.fail("Unknown call: $name")
        try {
            fn(m.getJSONArray("args"), answer)
        } catch (e: Exception) {
            Log.w("IPTViewer", "Call $name failed", e)
            answer.fail(e.message ?: e.javaClass.simpleName)
        }
    }
}
