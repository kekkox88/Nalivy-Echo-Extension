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
        // Fastest lanes first: Neptune (instant miss for other artists), NetEase FLAC, Tido FLAC.
        assertEquals("neptune", hq.split(",").first())
        // Every HQ lane comes before every lossy lane in HQ-first engines.
        val lanes = hq.split(",")
        val firstLossy = lanes.indexOfFirst { it != "neptune" && !it.endsWith("-hq") }
        assertEquals(3, firstLossy)
        assertEquals(listOf("neptune", "netease-hq", "tido-hq"), lanes.take(3))
        assertEquals("jiosaavn", lanes[3])
        assertEquals(true, hq.indexOf("youtube") > hq.indexOf("tido-hq"))
        assertEquals(true, hq.indexOf("jiosaavn") > hq.indexOf("tido-hq"))
        assertEquals(false, hq.contains("qobuz-hq"))
        assertEquals(false, hq.contains("qobuz-lossy"))
        val lossy = NalivyCoreExtension.laneOrderFor(NalivyCoreExtension.ENGINE_LOSSY)
        // Fastest lossy lane first: JioSaavn, then NetEase, YouTube, Tido.
        assertEquals("jiosaavn", lossy.split(",").first())
        assertEquals(true, lossy.indexOf("netease-lossy") < lossy.indexOf("youtube"))
        assertEquals(true, lossy.indexOf("youtube") < lossy.indexOf("tido-lossy"))
        assertEquals(false, lossy.contains("qobuz-lossy"))
        // YouTube Video is part of the YouTube lane (enable_ytv default on).
        assertEquals(true, hq.contains("youtube"))
        assertEquals(true, lossy.contains("youtube"))
        // Colibrì is the lossy data saver.
        assertEquals(lossy, NalivyCoreExtension.laneOrderFor("Colibrì"))
        // Unknown or empty engine follows the HQ-first order.
        assertEquals(hq, NalivyCoreExtension.laneOrderFor(null))
    }
}
