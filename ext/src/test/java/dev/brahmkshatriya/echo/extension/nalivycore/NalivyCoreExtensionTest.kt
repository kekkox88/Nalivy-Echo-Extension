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
        // Fastest lanes first: Neptune (instant miss for other artists), NetEase FLAC, Deezer FLAC, Arcod FLAC, Tido FLAC.
        assertEquals("neptune", hq.split(",").first())
        // Every HQ lane comes before every lossy lane in HQ-first engines.
        val lanes = hq.split(",")
        val firstLossy = lanes.indexOfFirst { it != "neptune" && !it.endsWith("-hq") }
        assertEquals(6, firstLossy)
        assertEquals(listOf("neptune", "netease-hq", "deezer-hq", "arcod-hq", "stash-hq", "tido-hq"), lanes.take(6))
        assertEquals("jiosaavn", lanes[6])
        assertEquals(true, hq.indexOf("youtube") > hq.indexOf("tido-hq"))
        assertEquals(true, hq.indexOf("jiosaavn") > hq.indexOf("tido-hq"))
        assertEquals(true, hq.indexOf("deezer-hq") < hq.indexOf("arcod-hq"))
        assertEquals(true, hq.indexOf("arcod-hq") < hq.indexOf("tido-hq"))
        assertEquals(true, hq.indexOf("arcod-hq") < hq.indexOf("stash-hq"))
        assertEquals(true, hq.indexOf("stash-hq") < hq.indexOf("tido-hq"))
        val lossy = NalivyCoreExtension.laneOrderFor(NalivyCoreExtension.ENGINE_LOSSY)
        // Fastest lossy lane first: JioSaavn, then NetEase, Deezer, YouTube, Tido.
        assertEquals("jiosaavn", lossy.split(",").first())
        assertEquals(true, lossy.indexOf("netease-lossy") < lossy.indexOf("deezer-lossy"))
        assertEquals(true, lossy.indexOf("netease-lossy") < lossy.indexOf("stash-lossy"))
        assertEquals(true, lossy.indexOf("stash-lossy") < lossy.indexOf("deezer-lossy"))
        assertEquals(true, lossy.indexOf("deezer-lossy") < lossy.indexOf("youtube"))
        assertEquals(true, lossy.indexOf("youtube") < lossy.indexOf("tido-lossy"))
        // YouTube Video is off in Echo: the YouTube lane stays but enable_ytv is false.
        assertEquals(true, hq.contains("youtube"))
        assertEquals(true, lossy.contains("youtube"))
        // Colibrì is the lossy data saver.
        assertEquals(lossy, NalivyCoreExtension.laneOrderFor("Colibrì"))
        // Unknown or empty engine follows the HQ-first order.
        assertEquals(hq, NalivyCoreExtension.laneOrderFor(null))
    }
}
