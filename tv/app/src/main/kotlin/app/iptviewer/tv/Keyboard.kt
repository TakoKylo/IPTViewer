package app.iptviewer.tv

import android.content.Context
import android.graphics.Insets
import android.os.Build
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.inputmethod.InputMethodManager

/**
 * The on-screen keyboard. It doesn't open each time the remote passes a text box, only when OK is pressed on
 * one. [onPage]: a website has the remote. [changed] hears whether it shows, and how much of the window's height it
 * covers (0 to 1).
 */
class Keyboard(private val root: View, private val onPage: () -> Boolean, private val changed: (shown: Boolean, height: Float) -> Unit) {
    private val manager = root.context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
    private var shown = false
    private var height = 0f

    /** The interface, or a web page in front of it, has the focus in a text box. */
    var inTextBox = false
        set(now) {
            field = now
            // A website opens it by itself, a moment after OK on a text box. If the remote has gone somewhere else by then
            // (the side menu, say), it has to go again.
            if (!now) root.postDelayed({ if (!inTextBox && !onPage()) close(root) }, 200)
        }

    /** Keyboards: somebody typed a letter on them. (Some remotes say that they have every key there is.) */
    private val keyboards = HashSet<Int>()
    private fun fromRemote(e: KeyEvent): Boolean {
        if (e.flags and KeyEvent.FLAG_SOFT_KEYBOARD != 0) return false
        if (Character.isLetter(e.unicodeChar)) keyboards += e.deviceId
        return e.deviceId !in keyboards
    }

    init {
        if (Build.VERSION.SDK_INT >= 30) {
            val keyboard = WindowInsets.Type.ime()
            root.setOnApplyWindowInsetsListener { v, insets ->
                val covered = insets.getInsets(keyboard).bottom
                report(insets.isVisible(keyboard), if (v.height > 0) covered / v.height.toFloat() else 0f)
                // The WebViews don't hear of it: newer ones make room for it too, so the page would move up twice as far.
                WindowInsets.Builder(insets).setInsets(keyboard, Insets.NONE).build()
            }
        }
    }

    private fun report(now: Boolean, covered: Float = 0f) {
        // Google TV's own keyboard floats over the window and doesn't say how high it is, and before Android 11 none
        // did: about half of the screen is usual.
        val high = if (now && covered == 0f) 0.5f else covered
        if (now == shown && high == height) return
        shown = now
        height = high
        changed(now, high)
    }

    /** OK on a text box: true when it is up to the keyboard now, and nobody else should get the key. */
    fun wants(e: KeyEvent): Boolean {
        val remote = fromRemote(e) // a real keyboard's Enter keeps its meaning: done typing
        val ok = e.keyCode == KeyEvent.KEYCODE_DPAD_CENTER || (e.keyCode == KeyEvent.KEYCODE_ENTER && remote)
        return ok && inTextBox && !shown
    }

    /** ← and → of a remote go on to what is beside the text box. Only a keyboard moves the cursor in the text. */
    fun passes(e: KeyEvent) = (e.keyCode == KeyEvent.KEYCODE_DPAD_LEFT || e.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) && inTextBox && !shown && fromRemote(e)

    fun open(view: View) {
        // (Asking again for the focus would make a WebView move it to the page's next element.)
        if (!view.isFocused) view.requestFocus()
        // The interface's text boxes don't open the keyboard by themselves, and a WebView doesn't even tell the keyboard
        // about such a box. This makes the keyboard ask what it is for; without, it may come up empty.
        manager.restartInput(view)
        manager.showSoftInput(view, 0)
        if (Build.VERSION.SDK_INT < 30) report(true)
    }

    /** Before Android 11: Back closes the keyboard, and only this hears of it (see onKeyPreIme). */
    fun closing(e: KeyEvent) {
        if (Build.VERSION.SDK_INT < 30 && e.keyCode == KeyEvent.KEYCODE_BACK && e.action == KeyEvent.ACTION_UP) report(false)
    }

    fun close(view: View) {
        manager.hideSoftInputFromWindow(view.windowToken, 0)
        if (Build.VERSION.SDK_INT < 30) report(false)
    }
}
