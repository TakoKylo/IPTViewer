package app.iptviewer.tv

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.util.TimestampAdjuster
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.hls.HlsExtractorFactory
import androidx.media3.exoplayer.hls.HlsMediaChunkExtractor
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorInput
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.ForwardingExtractorOutput
import androidx.media3.extractor.ForwardingTrackOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.text.SubtitleParser

/**
 * TV channels sometimes announce a track they never send, such as a second language that isn't on right now.
 * The player only starts when it knows what is in every track, so it would wait for that one forever. Here the
 * missing tracks are given up once the others have been coming in for a while.
 */
@OptIn(UnstableApi::class)
private class Announced(output: ExtractorOutput) : ForwardingExtractorOutput(output) {
    private val tracks = LinkedHashMap<Int, Track>()
    private var complete = false

    override fun track(id: Int, type: Int): TrackOutput = tracks.getOrPut(id) { Track(super.track(id, type), type) }

    override fun endTracks() {
        complete = true
        super.endTracks()
    }

    private inner class Track(output: TrackOutput, val type: Int) : ForwardingTrackOutput(output) {
        private var known = false
        private var from = C.TIME_UNSET

        override fun format(format: Format) {
            known = true
            super.format(format)
        }

        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
            super.sampleMetadata(timeUs, flags, size, offset, cryptoData)
            if (!complete) return
            if (from == C.TIME_UNSET) from = timeUs
            for (other in tracks.values) {
                // What a picture looks like is only said once every few seconds, so that takes longer.
                val patience = if (other.type == C.TRACK_TYPE_VIDEO) 12 * C.MICROS_PER_SECOND else 2 * C.MICROS_PER_SECOND
                if (!other.known && timeUs - from > patience) other.format(NOTHING)
            }
        }
    }

    private companion object {
        val NOTHING: Format = Format.Builder().setSampleMimeType("application/x-nothing").build()
    }
}

/** An extractor for a channel that is sent in one go. */
@OptIn(UnstableApi::class)
class PatientExtractor(private val inner: Extractor) : Extractor {
    override fun init(output: ExtractorOutput) = inner.init(Announced(output))
    override fun sniff(input: ExtractorInput) = inner.sniff(input)
    override fun read(input: ExtractorInput, seekPosition: PositionHolder) = inner.read(input, seekPosition)
    override fun seek(position: Long, timeUs: Long) = inner.seek(position, timeUs)
    override fun release() = inner.release()
}

/** The same for channels that come in pieces. */
@OptIn(UnstableApi::class)
class PatientHlsExtractors(private val inner: HlsExtractorFactory) : HlsExtractorFactory {
    override fun createExtractor(
        uri: Uri, format: Format, muxedCaptionFormats: List<Format>?, timestampAdjuster: TimestampAdjuster,
        responseHeaders: Map<String, List<String>>, sniffingExtractorInput: ExtractorInput, playerId: PlayerId,
    ): HlsMediaChunkExtractor = Piece(inner.createExtractor(uri, format, muxedCaptionFormats, timestampAdjuster, responseHeaders, sniffingExtractorInput, playerId))

    override fun setSubtitleParserFactory(factory: SubtitleParser.Factory) = apply { inner.setSubtitleParserFactory(factory) }
    override fun getOutputTextFormat(sourceFormat: Format) = inner.getOutputTextFormat(sourceFormat)

    private class Piece(private val inner: HlsMediaChunkExtractor) : HlsMediaChunkExtractor by inner {
        override fun init(extractorOutput: ExtractorOutput) = inner.init(Announced(extractorOutput))
        override fun recreate() = Piece(inner.recreate())
    }
}
