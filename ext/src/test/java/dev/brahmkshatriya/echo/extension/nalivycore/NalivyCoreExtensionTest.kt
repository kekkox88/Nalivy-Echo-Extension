package dev.brahmkshatriya.echo.extension.nalivycore

import org.junit.Assert.assertEquals
import org.junit.Test

class NalivyCoreExtensionTest {

    @Test
    fun echoQualityMapsToEngine() {
        assertEquals(NalivyCoreExtension.ENGINE_HQ, NalivyCoreExtension.engineForEchoQuality("highest"))
        assertEquals(NalivyCoreExtension.ENGINE_ADAPTIVE, NalivyCoreExtension.engineForEchoQuality("medium"))
        assertEquals(NalivyCoreExtension.ENGINE_LOSSY, NalivyCoreExtension.engineForEchoQuality("lowest"))
        assertEquals(NalivyCoreExtension.ENGINE_ADAPTIVE, NalivyCoreExtension.engineForEchoQuality(null))
        assertEquals(NalivyCoreExtension.ENGINE_ADAPTIVE, NalivyCoreExtension.engineForEchoQuality("off"))
    }

    @Test
    fun laneOrderPutsHqLanesBeforeLossy() {
        val hq = NalivyCoreExtension.laneOrderFor(NalivyCoreExtension.ENGINE_ADAPTIVE)
        // Qobuz FLAC is the first lane: it answers in 6-9 s and must own the full window.
        assertEquals("qobuz-hq", hq.split(",").first())
        // Every HQ lane comes before every lossy lane in HQ-first engines.
        val lanes = hq.split(",")
        val firstLossy = lanes.indexOfFirst { !it.endsWith("-hq") }
        assertEquals(3, firstLossy)
        assertEquals(listOf("qobuz-hq", "netease-hq", "tido-hq"), lanes.take(3))
        assertEquals(true, hq.indexOf("youtube") > hq.indexOf("tido-hq"))
        assertEquals(true, hq.indexOf("jiosaavn") > hq.indexOf("tido-hq"))
        val lossy = NalivyCoreExtension.laneOrderFor(NalivyCoreExtension.ENGINE_LOSSY)
        assertEquals("netease-lossy", lossy.split(",").first())
        // 320 kbps AAC/MP3 lanes come before YouTube Opus; Tido lossy is last.
        assertEquals(true, lossy.indexOf("jiosaavn") < lossy.indexOf("youtube"))
        assertEquals(true, lossy.indexOf("qobuz-lossy") < lossy.indexOf("youtube"))
        assertEquals(true, lossy.indexOf("youtube") < lossy.indexOf("tido-lossy"))
        // Colibrì is the lossy data saver.
        assertEquals(lossy, NalivyCoreExtension.laneOrderFor("Colibrì"))
        // Unknown or empty engine follows the HQ-first order.
        assertEquals(hq, NalivyCoreExtension.laneOrderFor(null))
    }
}
