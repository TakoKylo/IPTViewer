package app.iptviewer.tv

import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorInput
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Tracks a channel announces but never sends must not hold up the others, and a slow one must not be given up. */
class AnnouncedTest {
    private class Track : TrackOutput {
        var format: Format? = null
        override fun format(format: Format) {
            this.format = format
        }
        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int) = length
        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) = Unit
        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) = Unit
    }

    private class Channel(vararg types: Int) : Extractor {
        val player = types.map { Track() }
        val sent = arrayOfNulls<TrackOutput>(types.size)
        private val kinds = types

        init {
            PatientExtractor(this).init(object : ExtractorOutput {
                override fun track(id: Int, type: Int) = player[id]
                override fun endTracks() = Unit
                override fun seekMap(seekMap: SeekMap) = Unit
            })
        }

        override fun init(output: ExtractorOutput) {
            for (i in kinds.indices) sent[i] = output.track(i, kinds[i])
            output.endTracks()
        }

        fun known(track: Int, mime: String) = sent[track]!!.format(Format.Builder().setSampleMimeType(mime).build())
        fun send(track: Int, seconds: Double) = sent[track]!!.sampleMetadata((seconds * C.MICROS_PER_SECOND).toLong(), 0, 1, 0, null)

        override fun sniff(input: ExtractorInput) = true
        override fun read(input: ExtractorInput, seekPosition: PositionHolder) = Extractor.RESULT_CONTINUE
        override fun seek(position: Long, timeUs: Long) = Unit
        override fun release() = Unit
    }

    @Test fun `a second sound that never comes`() {
        val c = Channel(C.TRACK_TYPE_VIDEO, C.TRACK_TYPE_AUDIO, C.TRACK_TYPE_AUDIO)
        c.known(0, "video/avc")
        c.known(1, "audio/mpeg-L2")
        for (t in 0..19) c.send(0, 100 + t / 10.0)
        assertNull("two seconds of patience", c.player[2].format)
        c.send(0, 102.1)
        assertEquals("application/x-nothing", c.player[2].format?.sampleMimeType)
        assertEquals("audio/mpeg-L2", c.player[1].format?.sampleMimeType)
    }

    @Test fun `a picture is waited for longer than sound`() {
        val c = Channel(C.TRACK_TYPE_VIDEO, C.TRACK_TYPE_AUDIO)
        c.known(1, "audio/ac3")
        for (t in 0..11) c.send(1, t.toDouble())
        assertNull(c.player[0].format)
        c.known(0, "video/avc")
        c.send(1, 13.0)
        assertEquals("video/avc", c.player[0].format?.sampleMimeType)
    }
}
