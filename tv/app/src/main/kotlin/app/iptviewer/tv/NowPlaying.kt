package app.iptviewer.tv

import android.content.Context
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import org.json.JSONObject

/**
 * What is playing, for the TV: its "now playing" card, the Assistant ("pause", "next channel") and the buttons on
 * the picture-in-picture window. The interface says it through navigator.mediaSession, like the PC app does
 * (tv/web/js/boot.js); [press] tells it which button was used, by the names it knows.
 */
class NowPlaying(context: Context, private val press: (String) -> Unit) {
    private val session = MediaSession(context, "IPTViewer").apply {
        setCallback(object : MediaSession.Callback() {
            override fun onPlay() = press("play")
            override fun onPause() = press("pause")
            override fun onStop() = press("stop")
            override fun onSkipToNext() = press("nexttrack")
            override fun onSkipToPrevious() = press("previoustrack")
        })
    }

    fun update(m: JSONObject) {
        if (m.has("title")) {
            session.setMetadata(
                MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, m.getString("title"))
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, m.optString("artist"))
                    .build(),
            )
        }
        val state = when (m.optString("state")) {
            "" -> return
            "playing" -> PlaybackState.STATE_PLAYING
            "paused" -> PlaybackState.STATE_PAUSED
            else -> PlaybackState.STATE_NONE
        }
        session.setPlaybackState(
            PlaybackState.Builder()
                .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP or
                        PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS,
                )
                .build(),
        )
        session.isActive = state != PlaybackState.STATE_NONE
    }

    fun release() = session.release()
}
