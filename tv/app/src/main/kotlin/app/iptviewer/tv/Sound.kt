package app.iptviewer.tv

import android.content.Context
import android.os.Handler
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.decoder.CryptoConfig
import androidx.media3.decoder.DecoderException
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.decoder.SimpleDecoder
import androidx.media3.decoder.SimpleDecoderOutputBuffer
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.audio.AudioRendererEventListener
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DecoderAudioRenderer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector

/** What the device can decode, or the amplifier behind it, is left to them. The app only decodes the rest. */
@OptIn(UnstableApi::class)
class Renderers(context: Context) : DefaultRenderersFactory(context) {
    init {
        setEnableDecoderFallback(true)
    }

    override fun buildAudioRenderers(context: Context, extensions: Int, selector: MediaCodecSelector, fallback: Boolean, sink: AudioSink, handler: Handler, listener: AudioRendererEventListener, out: ArrayList<Renderer>) {
        super.buildAudioRenderers(context, extensions, selector, fallback, sink, handler, listener, out)
        out += SoundRenderer(handler, listener, sink)
    }
}

/** Plays sound formats that are common on TV channels, but that many devices have no decoder for. */
@OptIn(UnstableApi::class)
private class SoundRenderer(handler: Handler, listener: AudioRendererEventListener, sink: AudioSink) : DecoderAudioRenderer<SoundDecoder>(handler, listener, sink) {
    override fun getName() = "SoundRenderer"

    override fun supportsFormatInternal(format: Format) =
        if (SoundDecoder.nameOf(format) != null && sinkSupportsFormat(pcm(format.channelCount, format.sampleRate))) C.FORMAT_HANDLED
        else C.FORMAT_UNSUPPORTED_SUBTYPE

    override fun createDecoder(format: Format, crypto: CryptoConfig?) = SoundDecoder(SoundDecoder.nameOf(format)!!)

    override fun getOutputFormat(decoder: SoundDecoder) = pcm(decoder.channels, decoder.rate)

    private fun pcm(channels: Int, rate: Int) = Util.getPcmFormat(C.ENCODING_PCM_16BIT, channels, rate)
}

@OptIn(UnstableApi::class)
private class SoundException(message: String, cause: Throwable? = null) : DecoderException(message, cause)

/** One of FFmpeg's decoders (tv/sound/decoder.c). */
@OptIn(UnstableApi::class)
private class SoundDecoder(private val codec: String) :
    SimpleDecoder<DecoderInputBuffer, SimpleDecoderOutputBuffer, SoundException>(arrayOfNulls(BUFFERS), arrayOfNulls(BUFFERS)) {

    private val handle = open(codec).also { if (it == 0L) throw SoundException("No decoder for $codec") }

    /** Known once the first sound has been decoded. */
    @Volatile var channels = 0
        private set
    @Volatile var rate = 0
        private set

    init {
        setInitialInputBufferSize(6 * 1024)
    }

    override fun getName() = "FFmpeg $codec"
    override fun createInputBuffer() = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_DIRECT)
    override fun createOutputBuffer() = SimpleDecoderOutputBuffer(::releaseOutputBuffer)
    override fun createUnexpectedDecodeException(error: Throwable) = SoundException("Unexpected decoding error", error)

    override fun decode(input: DecoderInputBuffer, output: SimpleDecoderOutputBuffer, reset: Boolean): SoundException? {
        if (reset) flush(handle)
        val data = input.data!!
        val sound = output.init(input.timeUs, ROOM)
        val size = decode(handle, data, data.limit(), sound, ROOM)
        if (size == 0) {
            output.shouldBeSkipped = true
            return null
        }
        if (channels == 0) {
            rate = rate(handle)
            channels = channels(handle)
        }
        sound.position(0)
        sound.limit(size)
        return null
    }

    override fun release() {
        super.release() // (waits until decode is done)
        close(handle)
    }

    private external fun open(codec: String): Long
    private external fun decode(handle: Long, input: java.nio.ByteBuffer, size: Int, output: java.nio.ByteBuffer, room: Int): Int
    private external fun channels(handle: Long): Int
    private external fun rate(handle: Long): Int
    private external fun flush(handle: Long)
    private external fun close(handle: Long)

    companion object {
        private const val BUFFERS = 16
        private const val ROOM = 128 * 1024

        private val available = try {
            System.loadLibrary("sound")
            true
        } catch (e: UnsatisfiedLinkError) {
            Log.w("IPTViewer", "No sound decoders for this kind of device", e)
            false
        }

        /** FFmpeg's name for the decoder of a format, if there is one here. */
        fun nameOf(format: Format) = if (!available) null else when (format.sampleMimeType) {
            MimeTypes.AUDIO_MPEG_L1, MimeTypes.AUDIO_MPEG_L2 -> "mp2float"
            MimeTypes.AUDIO_AC3 -> "ac3"
            MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> "eac3"
            MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD -> "dca"
            else -> null
        }
    }
}
