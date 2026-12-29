package app.iptviewer.tv

import android.os.Handler
import android.os.Looper
import android.view.KeyEvent

/**
 * The remote's buttons. Arrows, OK, numbers and letters go to whatever has the focus, like keys on a PC. The
 * others are passed on to the interface by the names it knows (tv/web/js/tv-shell.js), wherever the focus is.
 * A website that has the remote (YouTube) gets those too, except for the way out.
 */
class Remote(val press: (key: String, repeat: Boolean) -> Unit) {
    private val clock = Handler(Looper.getMainLooper())
    private var back = false // Back is down, and not held long enough yet to open the side menu
    private val hold = Runnable {
        back = false
        press("SideMenu", false)
    }

    fun takes(e: KeyEvent, website: Boolean) = e.keyCode in if (website) APP_ONLY else KEYS.keys

    fun handle(e: KeyEvent) {
        val down = e.action == KeyEvent.ACTION_DOWN
        if (e.keyCode != KeyEvent.KEYCODE_BACK) {
            if (down) press(KEYS.getValue(e.keyCode), e.repeatCount > 0)
        } else if (down && e.repeatCount == 0) {
            back = true
            clock.postDelayed(hold, HOLD_MS)
        } else if (!down) {
            clock.removeCallbacks(hold)
            if (back && !e.isCanceled) press("GoBack", false)
            back = false
        }
    }

    private companion object {
        const val HOLD_MS = 600L
        val APP_ONLY = setOf(KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_GUIDE, KeyEvent.KEYCODE_TV, KeyEvent.KEYCODE_SETTINGS)

        val KEYS = mapOf(
            KeyEvent.KEYCODE_BACK to "GoBack",
            KeyEvent.KEYCODE_MENU to "Menu",
            KeyEvent.KEYCODE_CHANNEL_UP to "ChannelUp",
            KeyEvent.KEYCODE_CHANNEL_DOWN to "ChannelDown",
            KeyEvent.KEYCODE_LAST_CHANNEL to "LastChannel",
            KeyEvent.KEYCODE_GUIDE to "Guide",
            KeyEvent.KEYCODE_TV to "LiveTV",
            KeyEvent.KEYCODE_INFO to "Info",
            KeyEvent.KEYCODE_SEARCH to "Search",
            KeyEvent.KEYCODE_SETTINGS to "Settings",
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE to "MediaPlayPause",
            KeyEvent.KEYCODE_MEDIA_PLAY to "MediaPlay",
            KeyEvent.KEYCODE_MEDIA_PAUSE to "MediaPause",
            KeyEvent.KEYCODE_MEDIA_STOP to "MediaStop",
            KeyEvent.KEYCODE_MEDIA_NEXT to "MediaTrackNext",
            KeyEvent.KEYCODE_MEDIA_PREVIOUS to "MediaTrackPrevious",
            KeyEvent.KEYCODE_MEDIA_REWIND to "MediaRewind",
            KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD to "MediaRewind",
            KeyEvent.KEYCODE_MEDIA_STEP_BACKWARD to "MediaRewind",
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD to "MediaFastForward",
            KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD to "MediaFastForward",
            KeyEvent.KEYCODE_MEDIA_STEP_FORWARD to "MediaFastForward",
            KeyEvent.KEYCODE_BOOKMARK to "ColorF2Yellow", // ☆: favorites, like the yellow button
            KeyEvent.KEYCODE_PROG_RED to "ColorF0Red",
            KeyEvent.KEYCODE_PROG_GREEN to "ColorF1Green",
            KeyEvent.KEYCODE_PROG_YELLOW to "ColorF2Yellow",
            KeyEvent.KEYCODE_PROG_BLUE to "ColorF3Blue",
        )
    }
}
