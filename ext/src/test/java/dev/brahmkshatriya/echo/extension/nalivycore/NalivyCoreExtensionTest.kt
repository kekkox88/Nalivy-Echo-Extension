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
        // Neptune is the first lane (instant miss for other artists); Qobuz FLAC is next.
        assertEquals("neptune", hq.split(",").first())
        // Every HQ lane comes before every lossy lane in HQ-first engines.
        val lanes = hq.split(",")
        val firstLossy = lanes.indexOfFirst { it != "neptune" && !it.endsWith("-hq") }
        assertEquals(4, firstLossy)
        assertEquals(listOf("neptune", "qobuz-hq", "netease-hq", "tido-hq"), lanes.take(4))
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
