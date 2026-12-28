package app.iptviewer.tv

import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.SurfaceView
import android.view.View
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.TimestampAdjuster
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.ByteArrayDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.hls.DefaultHlsExtractorFactory
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.upstream.DefaultAllocator
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ExtractorsFactory
import androidx.media3.extractor.text.SubtitleParser
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory
import androidx.media3.extractor.ts.TsExtractor
import app.iptviewer.tv.server.Exchange
import app.iptviewer.tv.server.Streams
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The TV's own video player, behind the interface. What plays and what happens after an error is decided by the
 * player code in the page (tv/web/js/player.js), as on the PC; this only plays it, and [tell]s how that goes.
 */
@OptIn(UnstableApi::class)
class VideoPlayer(context: Context, private val streams: Streams, private val media: OkHttpClient, private val tell: (JSONObject) -> Unit) : Player.Listener {
    val stage = Stage(context)

    private val buffers = Buffers()
    private val exo = ExoPlayer.Builder(context, Renderers(context))
        .setLoadControl(buffers)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
        .setHandleAudioBecomingNoisy(true)
        .build()
    private val clock = Handler(Looper.getMainLooper())
    private val window = Timeline.Window()

    /** The page numbers what it opens, so it can tell late messages about the previous channel apart. */
    private var seq = 0
    private var parked: Exchange? = null
    private var started = false
    private var frames = 0
    private var framesAt = 0L

    init {
        exo.setVideoSurfaceView(stage.surface)
        // Subtitles aren't shown (as on the PC), so they needn't be fetched either.
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
        exo.addListener(this)
    }

    // ---------------------------------------------------------------- what the page asks for

    /**
     * type hls: url is /api/proxy?url=…&ua=…, whose playlist is read directly here.
     * type ts or flv: url is /api/parked/<id>, the connection the server code opened (see Streams).
     */
    fun open(seq: Int, type: String, url: String, quality: String) {
        stop()
        this.seq = seq
        val source = if (type == "hls") {
            val q = Uri.parse("http://localhost$url")
            hls(q.getQueryParameter("url")!!, q.getQueryParameter("ua").orEmpty())
        } else {
            parked = streams.take(url.substringAfterLast('/'))
            parked?.let(::progressive) ?: return say("error", "code" to PlaybackException.ERROR_CODE_IO_UNSPECIFIED, "text" to "The stream expired, please retry.")
        }
        buffers.steady = type != "hls"
        val height = quality.toIntOrNull()
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .clearOverrides()
            .setMaxVideoSize(Int.MAX_VALUE, height ?: Int.MAX_VALUE)
            .setForceHighestSupportedBitrate(height != null)
            .build()
        exo.setMediaSource(source)
        exo.playWhenReady = true
        exo.prepare()
    }

    fun stop() {
        stage.covered = true
        stage.aspect = 0f
        started = false
        // First the connection: closing it is what ends a read that is waiting for data.
        parked?.close()
        parked = null
        exo.stop()
        exo.clearMediaItems()
        clock.removeCallbacksAndMessages(null)
    }

    fun play() = exo.play()
    fun pause() = exo.pause()
    fun volume(value: Double) {
        exo.volume = value.toFloat()
    }

    /** A quality from the list sent with "tracks", or -1 for automatic. */
    fun level(index: Int) {
        val video = exo.currentTracks.groups.firstOrNull { it.type == C.TRACK_TYPE_VIDEO } ?: return
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
            .clearVideoSizeConstraints()
            .setForceHighestSupportedBitrate(false)
            .apply { if (index >= 0) setOverrideForType(TrackSelectionOverride(video.mediaTrackGroup, index)) }
            .build()
    }

    fun release() {
        stop()
        exo.release()
    }

    // ---------------------------------------------------------------- what the page hears

    private fun say(what: String, vararg more: Pair<String, Any?>) {
        val m = JSONObject().put("seq", seq).put("what", what)
        for ((k, v) in more) m.put(k, v)
        tell(m)
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        stage.keepScreenOn = isPlaying
        clock.removeCallbacksAndMessages(null)
        if (!isPlaying) return
        started = true
        frames = 0
        say("playing", "t" to position())
        clock.postDelayed(::tick, TICK)
    }

    private fun tick() {
        say("time", "t" to position())
        measure()
        clock.postDelayed(::tick, TICK)
    }

    override fun onPlaybackStateChanged(state: Int) {
        if (state == Player.STATE_BUFFERING && started) say("waiting")
        if (state == Player.STATE_ENDED) say("ended", "t" to position())
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        // Another app started playing, or the headphones were unplugged.
        if (!playWhenReady && reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) say("interrupted")
    }

    override fun onPlayerError(error: PlaybackException) {
        if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
            // Paused for longer than the provider keeps: on with what is live now.
            exo.seekToDefaultPosition()
            exo.prepare()
            return
        }
        say("error", "code" to error.errorCode, "name" to error.errorCodeName, "detail" to "${error.cause ?: error}")
    }

    override fun onVideoSizeChanged(size: VideoSize) {
        if (size.width == 0 || size.height == 0) return
        val width = size.width * size.pixelWidthHeightRatio
        stage.aspect = width / size.height
        say("size", "width" to width.roundToInt(), "height" to size.height)
    }

    override fun onRenderedFirstFrame() {
        stage.covered = false
    }

    override fun onTracksChanged(tracks: Tracks) {
        if (tracks.isEmpty) return
        val levels = JSONArray()
        tracks.groups.firstOrNull { it.type == C.TRACK_TYPE_VIDEO }?.let { video ->
            for (i in 0 until video.length) {
                val f = video.getTrackFormat(i)
                // (No height: the page leaves it out.)
                val height = if (video.isTrackSupported(i)) f.height.coerceAtLeast(0) else 0
                levels.put(JSONObject().put("height", height).put("frameRate", rate(f)).put("bitrate", f.bitrate.coerceAtLeast(0)))
            }
        }
        say("tracks", "levels" to levels, "video" to kind(tracks, C.TRACK_TYPE_VIDEO), "audio" to kind(tracks, C.TRACK_TYPE_AUDIO))
    }

    /** What the channel sends of one kind, and whether this device can play it. Null when it sends none. */
    private fun kind(tracks: Tracks, type: Int): JSONObject? {
        val groups = tracks.groups.filter { it.type == type }.ifEmpty { return null }
        val f = groups.first().getTrackFormat(0)
        return JSONObject().put("ok", groups.any { it.isSupported }).put("mime", f.sampleMimeType ?: f.codecs.orEmpty())
    }

    private fun rate(f: Format?) = f?.frameRate?.takeIf { it > 0 }?.roundToInt() ?: 0

    /** Frames per second. TV channels don't say, so they are counted, over about four seconds. */
    private fun measure() {
        val counters = exo.videoDecoderCounters ?: return
        val known = rate(exo.videoFormat)
        if (known > 0) {
            if (frames != -known) say("fps", "fps" to known)
            frames = -known
            return
        }
        counters.ensureUpdated()
        val n = counters.renderedOutputBufferCount + counters.skippedOutputBufferCount + counters.droppedBufferCount
        val now = exo.currentPosition
        if (frames <= 0) {
            frames = n
            framesAt = now
        } else if (now - framesAt >= 4000 || now < framesAt) {
            val fps = (n - frames) * 1000.0 / (now - framesAt)
            RATES.minBy { abs(it - fps) }.let { if (abs(it - fps) < 1.6) say("fps", "fps" to it) }
            frames = n
            framesAt = now
        }
    }

    /** Seconds since the start. For a live playlist, whose start moves along, since what came first in it. */
    private fun position(): Double {
        val t = exo.currentTimeline
        val start = if (t.isEmpty) 0 else t.getWindow(exo.currentMediaItemIndex, window).positionInFirstPeriodMs
        return (exo.currentPosition + start) / 1000.0
    }

    // ---------------------------------------------------------------- sources

    private fun progressive(x: Exchange): MediaSource {
        // Anything that isn't MPEG-TS after all (radio is often plain MP3 or AAC) is recognised by its content.
        val isTs = x.body.buffer.size > 0 && x.body.buffer[0] == TsExtractor.TS_SYNC_BYTE.toByte()
        val extractors = if (isTs) ExtractorsFactory { arrayOf(PatientExtractor(tsExtractor())) } else DefaultExtractorsFactory().setTsExtractorFlags(TS_FLAGS)
        return ProgressiveMediaSource.Factory({ ParkedSource(x) }, extractors)
            .setLoadErrorHandlingPolicy(OneChance)
            .createMediaSource(MediaItem.fromUri(x.url))
    }

    private fun tsExtractor() = TsExtractor(
        TsExtractor.MODE_SINGLE_PMT, 0, SubtitleParser.Factory.UNSUPPORTED, TimestampAdjuster(0),
        DefaultTsPayloadReaderFactory(TS_FLAGS), TsExtractor.DEFAULT_TIMESTAMP_SEARCH_BYTES,
    )

    private fun hls(url: String, userAgent: String): MediaSource {
        val http = OkHttpDataSource.Factory(media).setUserAgent(userAgent)
        val channel = Channel(Uri.parse(url)) { streams.playlist(url) }
        val item = MediaItem.Builder().setUri(url).setMimeType(MimeTypes.APPLICATION_M3U8)
            // Normal speed, always: no speeding up or slowing down to stay close to live.
            .setLiveConfiguration(MediaItem.LiveConfiguration.Builder().setMinPlaybackSpeed(1f).setMaxPlaybackSpeed(1f).build())
            .build()
        return HlsMediaSource.Factory(DataSource.Factory { ChannelSource(http.createDataSource(), channel) })
            .setExtractorFactory(PatientHlsExtractors(DefaultHlsExtractorFactory(TS_FLAGS, false)))
            .createMediaSource(item)
    }

    private companion object {
        const val TICK = 500L
        const val MAX_BYTES = 48 * 1024 * 1024
        val RATES = listOf(24, 25, 30, 50, 60)

        /** TV channels start in the middle and mark their pictures less neatly than video files do. And DTS sound the way FFmpeg marks it. */
        const val TS_FLAGS = DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES or
            DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS or DefaultTsPayloadReaderFactory.FLAG_ENABLE_HDMV_DTS_AUDIO_STREAMS
    }

    /** The connection of a parked channel can't be asked for a second time; the page opens the channel again instead. */
    private object OneChance : DefaultLoadErrorHandlingPolicy() {
        override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo) = C.TIME_UNSET
    }

    private class ParkedSource(private val x: Exchange) : BaseDataSource(true) {
        override fun open(spec: DataSpec): Long {
            transferInitializing(spec)
            transferStarted(spec)
            return C.LENGTH_UNSET.toLong()
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            val n = x.body.read(buffer, offset, length)
            if (n > 0) bytesTransferred(n)
            return if (n < 0) C.RESULT_END_OF_INPUT else n
        }

        override fun getUri(): Uri = Uri.parse(x.url)
        override fun close() = x.close()
    }

    /**
     * An HLS channel: [asked] is its address, [answered] where the provider sent the first request on to.
     * That is the address the player asks for from then on.
     */
    private class Channel(val asked: Uri, val fetched: () -> app.iptviewer.tv.server.Playlist?) {
        @Volatile var answered: Uri? = null
    }

    /**
     * Reads playlists and pieces of video. The channel's playlist is asked for at its own address every time,
     * like on the PC: where a provider sends it on to often works for only a few minutes.
     */
    private class ChannelSource(private val http: DataSource, private val channel: Channel) : DataSource {
        private var current = http

        override fun open(spec: DataSpec): Long {
            current = http
            if (spec.uri != channel.asked && spec.uri != channel.answered) return http.open(spec)
            val ready = channel.fetched() // read a moment ago to see what the channel is
            if (ready != null) current = ByteArrayDataSource(ready.text.toByteArray())
            val length = current.open(spec.withUri(if (ready != null) Uri.parse(ready.url) else channel.asked))
            if (spec.uri == channel.asked) channel.answered = current.uri
            return length
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int) = current.read(buffer, offset, length)
        override fun addTransferListener(listener: TransferListener) = http.addTransferListener(listener)
        override fun getUri() = current.uri
        override fun getResponseHeaders() = current.responseHeaders
        override fun close() = current.close()
    }

    private class Buffers : DefaultLoadControl(
        DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE),
        15_000, 15_000, // load more when less than this is ready…
        50_000, 50_000, // …up to this
        1_000, 1_000, // start with this much
        2_500, 2_500, // start again with this much after running dry
        MAX_BYTES, false, false, 0, false,
    ) {
        /**
         * A channel sent in one go sets its own pace: take what comes. Its clock can jump (a new programme, a
         * reset at the provider), which would make the number of seconds that are ready meaningless.
         */
        @Volatile var steady = false

        override fun shouldContinueLoading(p: LoadControl.Parameters) =
            if (steady) getAllocator(p.playerId).totalBytesAllocated < MAX_BYTES else super.shouldContinueLoading(p)
    }
}

/** Where the picture shows: black, with the video inside it in the chosen picture size (contain, cover or fill). */
class Stage(context: Context) : FrameLayout(context) {
    val surface = SurfaceView(context)
    private val cover = View(context).apply { setBackgroundColor(Color.BLACK) }

    /** Nothing to show yet: hides what is left of the previous channel. */
    var covered: Boolean
        get() = cover.visibility == VISIBLE
        set(on) {
            cover.visibility = if (on) VISIBLE else INVISIBLE
        }
    var aspect = 0f
        set(value) {
            field = value
            requestLayout()
        }
    var fit = "contain"
        set(value) {
            field = value
            requestLayout()
        }

    init {
        setBackgroundColor(Color.BLACK)
        addView(surface)
        addView(cover)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val w = r - l
        val h = b - t
        var sw = w
        var sh = h
        val own = w.toFloat() / h.coerceAtLeast(1)
        // (Almost the same shape: no hairline of black.)
        if (aspect > 0 && fit != "fill" && abs(aspect / own - 1) > 0.01) {
            if ((aspect > own) == (fit != "cover")) sh = (w / aspect).roundToInt() else sw = (h * aspect).roundToInt()
        }
        surface.measure(MeasureSpec.makeMeasureSpec(sw, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(sh, MeasureSpec.EXACTLY))
        surface.layout((w - sw) / 2, (h - sh) / 2, (w - sw) / 2 + sw, (h - sh) / 2 + sh)
        cover.layout(0, 0, w, h)
    }
}
