package dev.brahmkshatriya.echo.extension.nalivycore

import dev.brahmkshatriya.echo.common.clients.ExtensionClient
import dev.brahmkshatriya.echo.common.clients.SearchFeedClient
import dev.brahmkshatriya.echo.common.clients.TrackClient
import dev.brahmkshatriya.echo.common.helpers.ClientException
import dev.brahmkshatriya.echo.common.models.Artist
import dev.brahmkshatriya.echo.common.models.Feed
import dev.brahmkshatriya.echo.common.models.Feed.Companion.toFeed
import dev.brahmkshatriya.echo.common.models.NetworkConnection
import dev.brahmkshatriya.echo.common.models.NetworkRequest.Companion.toGetRequest
import dev.brahmkshatriya.echo.common.models.Shelf
import dev.brahmkshatriya.echo.common.models.Streamable
import dev.brahmkshatriya.echo.common.models.Streamable.Media.Companion.toMedia
import dev.brahmkshatriya.echo.common.models.Track
import dev.brahmkshatriya.echo.common.providers.GlobalSettingsProvider
import dev.brahmkshatriya.echo.common.providers.NetworkConnectionProvider
import dev.brahmkshatriya.echo.common.settings.Setting
import dev.brahmkshatriya.echo.common.settings.SettingList
import dev.brahmkshatriya.echo.common.settings.SettingSwitch
import dev.brahmkshatriya.echo.common.settings.Settings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.security.MessageDigest
import java.util.Locale
import java.util.logging.Logger

/**
 * Nalivy Core for Echo Neptune.
 *
 * Audio provider extension. It runs the Nalivy Core script (main.js, same code as
 * Nalivy Modular Edition) on Rhino and exposes the approved sources:
 * Deezer (Eclipse personal manifests), Tido (Tidal catalogue) with Monochrome fallback,
 * NetEase, JioSaavn and YouTube Music. YouTube Video is off: Echo Neptune has no
 * pipe extractor.
 *
 * How it is used:
 * - With the Combine extension: pick a metadata extension, then pick Nalivy Core
 *   as "Preferred Stream Extension". Combine sends "Title Artist" to search, takes
 *   the matching candidate and asks this extension for the audio URL.
 * - Directly: searching returns candidate splits of the query; the candidate that
 *   matches the typed song and artist plays through Nalivy Core.
 *
 * Search, loadTrack and loadStreamableMedia follow this contract:
 * - loadSearchFeed: candidate Track items, extras nc_title / nc_artist. One YouTube Music
 *   search (main.js hook yt-durations) adds the real track length to the candidates that
 *   match title and artist: Combine and the audio lanes then compare durations too, and
 *   the YouTube Music lane can play songs that NetEase, Tido and JioSaavn do not have.
 * - loadTrack: returns one Server streamable whose extras hold the track metadata.
 * - loadStreamableMedia: calls the main.js "audio-source" (or "download-source")
 *   hook and maps the answer to Echo Streamable sources.
 *
 * Network state: Echo injects NetworkConnectionProvider. The script gets it as
 * myspoti.network.metered, so Nuvola Adaptive picks HQ on Wi-Fi and lossy on
 * mobile data.
 *
 * Storage: Echo gives the extension its own SharedPreferences. The script uses
 * them for the lane cooldown, the lane ranking and the song cache, so those
 * stay active across calls.
 *
 * Echo quality (optional): with "Follow Echo quality" on, Echo's Stream Quality
 * and Unmetered Stream Quality select the engine (highest = HQ, medium =
 * Adaptive, lowest = Lossy). With it off, the engine setting is used.
 */
class NalivyCoreExtension : ExtensionClient, TrackClient, SearchFeedClient,
    GlobalSettingsProvider, NetworkConnectionProvider {

    private val json = Json
    private val logger: Logger = Logger.getLogger("NalivyCore")
    private var settings: Settings? = null
    private var globalSettings: Settings? = null

    @Volatile
    private var networkConnection: NetworkConnection = NetworkConnection.Unmetered

    override fun setNetworkConnection(networkConnection: NetworkConnection) {
        this.networkConnection = networkConnection
    }

    // Bounded LRU of confirmed candidate durations (title|artist -> ms).
    private val durationCache = object : LinkedHashMap<String, Long>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Long>?): Boolean = size > 64
    }

    private val host = object : NalivyJsHost.Host {
        override fun setting(key: String): String? = readSetting(key)
        override fun storageGet(key: String): String? = settings?.getString(STORE_PREFIX + key)
        override fun storageSet(key: String, value: String) {
            settings?.putString(STORE_PREFIX + key, value)
        }
        override fun storageRemove(key: String) {
            settings?.putString(STORE_PREFIX + key, null)
        }
        override fun log(line: String) {
            if (debugEnabled()) logger.info(line)
        }
        override fun locale(): String {
            val fromHost = globalSettings?.getString("echo.l10n.locale")
            return if (!fromHost.isNullOrBlank()) fromHost else Locale.getDefault().toLanguageTag()
        }
        override fun debug(): Boolean = debugEnabled()
        override fun metered(): Boolean = networkConnection == NetworkConnection.Metered
    }

    // Rhino is heavy: load main.js only when the first audio request arrives.
    private val js: NalivyJsHost by lazy { NalivyJsHost(MainJs.text(), host) }

    override fun setSettings(settings: Settings) {
        this.settings = settings
    }

    override fun setGlobalSettings(globalSettings: Settings) {
        this.globalSettings = globalSettings
    }

    override suspend fun getSettingItems(): List<Setting> = listOf(
        SettingList(
            "Engine and quality",
            "engine",
            "Nuvola Adaptive: HQ (FLAC) on Wi-Fi, lossy on mobile data. Nuvola HQ: FLAC first. Nuvola Lossy: lossy only.",
            listOf(ENGINE_ADAPTIVE, ENGINE_HQ, ENGINE_LOSSY),
            listOf(ENGINE_ADAPTIVE, ENGINE_HQ, ENGINE_LOSSY),
            0
        ),
        SettingSwitch(
            "Follow Echo quality", "followEchoQuality",
            "Use Echo's Stream Quality and Unmetered Stream Quality to pick the engine: highest = HQ, medium = Adaptive, lowest = Lossy. The engine setting is ignored.",
            false
        ),
        SettingSwitch("Song cache", "cacheSongs", "Reuses the audio address already found for a song for a few minutes.", true),
        SettingSwitch("First Available", "firstAvailable", "Asks a backup source only when needed: no parallel backup search (Tido fallback searches run only if the first request finds nothing).", false),
        SettingSwitch("Deezer · HQ and lossy", "enable_deezer", "Use Deezer (Eclipse personal manifests) for HQ (FLAC) and lossy (MP3 320) audio.", true),
        SettingSwitch("Arcod · HQ FLAC", "enable_arcod", "Use Arcod (arcod.xyz) for HQ (FLAC) audio: quality 27 first, then 7.", true),
        SettingSwitch("Tido · HQ and lossy", "enable_tido", "Use Tido for HQ (FLAC) and lossy (AAC) audio, with Monochrome (Tidal catalogue) and NetEase/Meting fallbacks.", true),
        SettingSwitch("NetEase · HQ and lossy", "enable_netease", "Use NetEase for FLAC (HQ) and AAC/MP3 (lossy) audio.", true),
        SettingSwitch("JioSaavn · lossy AAC/MP3", "enable_jiosaavn", "Use JioSaavn for lossy AAC/MP3 audio.", true),
        SettingSwitch("YouTube Music · lossy AAC/Opus", "enable_ytm", "Use YouTube Music for lossy AAC and OPUS audio.", true),
        SettingSwitch("Debug log", "debugLogs", "Writes extra diagnostic lines to the log.", false)
    )

    private fun followEchoQuality(): Boolean = settings?.getBoolean("followEchoQuality") == true

    // Same rule as Echo's player: on an unmetered network the unmetered quality wins
    // when set; otherwise the default stream quality is used (Echo default: medium).
    private fun echoQuality(): String? {
        val g = globalSettings ?: return null
        if (networkConnection == NetworkConnection.Unmetered) {
            val unmetered = g.getString("unmetered_stream_quality")
            if (!unmetered.isNullOrBlank() && unmetered != "off") return unmetered
        }
        return g.getString("stream_quality")?.takeIf { it.isNotBlank() }
    }

    private fun readSetting(key: String): String? {
        val s = settings
        return when (key) {
            "engine" -> if (followEchoQuality()) engineForEchoQuality(echoQuality())
            else s?.getString("engine")?.takeIf { it.isNotBlank() } ?: ENGINE_ADAPTIVE
            "matchToleranceMs" -> "15000"
            "b63Profile" -> "default"
            "adaptiveSwitch" -> "true"
            "debugLogs" -> (s?.getBoolean("debugLogs") ?: false).toString()
            "cacheSongs", "enable_deezer", "enable_arcod", "enable_tido", "enable_netease", "enable_jiosaavn", "enable_ytm" ->
                (s?.getBoolean(key) ?: true).toString()
            "firstAvailable" -> (s?.getBoolean("firstAvailable") ?: false).toString()
            // YouTube Video needs the Nalivy pipe extractor, which Echo Neptune does not have.
            "enable_ytv" -> "false"
            // Explicit lane order for Echo: reliable and exact first, then the other lanes.
            "laneOrder" -> laneOrderFor(
                if (followEchoQuality()) engineForEchoQuality(echoQuality())
                else s?.getString("engine")?.takeIf { it.isNotBlank() } ?: ENGINE_ADAPTIVE
            )
            // Smart Queue needs an ahead call from the player; Echo has no such hook.
            "smartQueue" -> "false"
            else -> s?.getString(key)
        }
    }

    private fun debugEnabled(): Boolean = settings?.getBoolean("debugLogs") == true

    // ── SearchFeedClient ──────────────────────────────────────────

    override suspend fun loadSearchFeed(query: String): Feed<Shelf> {
        val text = query.trim()
        if (text.isEmpty()) return emptyList<Shelf>().toFeed()
        val words = text.split(Regex("\\s+")).filter { it.isNotBlank() }
        val pairs = mutableListOf<Pair<String, String>>()
        if (words.size == 1) {
            pairs.add(words[0] to "")
        } else {
            val maxArtistWords = minOf(6, words.size - 1)
            // Shortest artist suffix first: for "Title Artist" this is the right split.
            for (k in 1..maxArtistWords) {
                val title = words.subList(0, words.size - k).joinToString(" ")
                val artist = words.subList(words.size - k, words.size).joinToString(" ")
                pairs.add(title to artist)
            }
        }
        val durations = withContext(Dispatchers.IO) { durationsFor(text, pairs) }
        val tracks = pairs.mapIndexed { i, pair ->
            candidateTrack(pair.first, pair.second, durations.getOrElse(i) { 0L })
        }
        val shelf = Shelf.Lists.Items(
            id = "nalivy_candidates",
            title = "Nalivy Core",
            list = tracks.toList(),
            subtitle = "Candidates: the song that matches the title and artist plays",
            type = Shelf.Lists.Type.Linear
        )
        return listOf<Shelf>(shelf).toFeed()
    }

    private fun candidateTrack(title: String, artist: String, durationMs: Long = 0L): Track {
        val extras = linkedMapOf("nc_title" to title, "nc_artist" to artist)
        return Track(
            id = "nalivy:" + sha1(title + "|" + artist),
            title = title,
            artists = if (artist.isBlank()) emptyList()
            else listOf(Artist(id = "nalivy-artist:" + sha1(artist), name = artist)),
            duration = durationMs.takeIf { it > 0 },
            extras = extras
        )
    }

    // ── Candidate durations (YouTube Music) ───────────────────────

    private fun durationKey(title: String, artist: String): String =
        title.trim().lowercase(Locale.ROOT) + "|" + artist.trim().lowercase(Locale.ROOT)

    private fun cachedDuration(title: String, artist: String): Long? {
        if (title.isBlank() || artist.isBlank()) return null
        synchronized(durationCache) { return durationCache[durationKey(title, artist)] }
    }

    private fun rememberDuration(title: String, artist: String, ms: Long) {
        if (title.isBlank() || artist.isBlank() || ms <= 0) return
        synchronized(durationCache) { durationCache[durationKey(title, artist)] = ms }
    }

    /**
     * One YouTube Music search for the whole query. main.js matches each hit (title and
     * artist, strict) against the candidate splits and answers the length in milliseconds.
     * A miss stays zero: the audio lanes then decide without a duration.
     */
    private fun durationsFor(query: String, pairs: List<Pair<String, String>>): List<Long> {
        val out = LongArray(pairs.size)
        val missing = mutableListOf<Int>()
        for ((i, pair) in pairs.withIndex()) {
            val known = cachedDuration(pair.first, pair.second)
            if (known != null && known > 0) out[i] = known
            else if (pair.first.isNotBlank() && pair.second.isNotBlank()) missing.add(i)
        }
        if (missing.isEmpty()) return out.toList()
        val asked = JsonArray(missing.map { i ->
            buildJsonObject {
                put("title", JsonPrimitive(pairs[i].first))
                put("artist", JsonPrimitive(pairs[i].second))
            }
        })
        val raw = runCatching { js.ytDurations(query.take(240), asked.toString(), DURATION_LOOKUP_MS) }.getOrNull()
        val list = raw?.let { text ->
            runCatching {
                (json.parseToJsonElement(text) as? JsonObject)?.get("durationsMs") as? JsonArray
            }.getOrNull()
        } ?: return out.toList()
        for ((j, i) in missing.withIndex()) {
            val ms = (list.getOrNull(j) as? JsonPrimitive)?.contentOrNull?.toLongOrNull() ?: 0L
            if (ms > 0) {
                out[i] = ms
                rememberDuration(pairs[i].first, pairs[i].second, ms)
            }
        }
        return out.toList()
    }

    // ── TrackClient ───────────────────────────────────────────────

    override suspend fun loadTrack(track: Track, isDownload: Boolean): Track {
        if (track.streamables.any { it.id.startsWith(STREAM_PREFIX) }) return track
        val title = track.extras["nc_title"]?.takeIf { it.isNotBlank() } ?: track.title
        val artist = track.extras["nc_artist"]?.takeIf { it.isNotBlank() }
            ?: track.artists.firstOrNull()?.name.orEmpty()
        val uri = track.extras["nc_uri"] ?: track.extras["uri"] ?: ""
        val extras = linkedMapOf(
            "nc_title" to title,
            "nc_artist" to artist,
            "nc_uri" to uri
        )
        track.album?.title?.let { extras["nc_album"] = it }
        track.duration?.let { extras["nc_durationMs"] = it.toString() }
        track.isrc?.let { extras["nc_isrc"] = it }
        val streamable = Streamable.server(
            id = STREAM_PREFIX + sha1(title + "|" + artist + "|" + uri),
            quality = 100,
            title = "Nalivy Core",
            extras = extras
        )
        return track.copy(streamables = listOf(streamable))
    }

    override suspend fun loadStreamableMedia(streamable: Streamable, isDownload: Boolean): Streamable.Media {
        val payload = payloadJson(streamable.extras, isDownload).toString()
        val raw = withContext(Dispatchers.IO) {
            if (isDownload) js.downloadSource(payload) else js.audioSource(payload)
        } ?: throw ClientException.NotSupported("Nalivy Core: no audio found for this song")
        return if (isDownload) downloadMedia(raw) else audioMedia(raw)
    }

    override suspend fun loadFeed(track: Track): Feed<Shelf>? = null

    // ── Mapping ───────────────────────────────────────────────────

    private fun payloadJson(extras: Map<String, String>, isDownload: Boolean): JsonObject {
        val now = System.currentTimeMillis()
        val budgetMs = if (isDownload) DOWNLOAD_BUDGET_MS else AUDIO_BUDGET_MS
        return buildJsonObject {
            put("title", JsonPrimitive(extras["nc_title"].orEmpty()))
            put("artist", JsonPrimitive(extras["nc_artist"].orEmpty()))
            extras["nc_album"]?.takeIf { it.isNotBlank() }?.let { put("album", JsonPrimitive(it)) }
            extras["nc_isrc"]?.takeIf { it.isNotBlank() }?.let { put("isrc", JsonPrimitive(it)) }
            extras["nc_uri"]?.takeIf { it.isNotBlank() }?.let { put("uri", JsonPrimitive(it)) }
            extras["nc_durationMs"]?.toLongOrNull()?.let { put("durationMs", JsonPrimitive(it)) }
            put("ahead", JsonPrimitive(false))
            put("quality", JsonPrimitive("cd"))
            // Time budget of this call, same fields the Nalivy app sends.
            put("_nalivyAudioBudgetMs", JsonPrimitive(budgetMs))
            put("_nalivyAudioDeadline", JsonPrimitive(now + budgetMs))
            // The user picked this song: foreground rules (HQ window first).
            if (!isDownload) put("_nalivyPlaybackFirst", JsonPrimitive(true))
        }
    }

    private fun parseObject(raw: String): JsonObject =
        runCatching { json.parseToJsonElement(raw).jsonObject }.getOrDefault(JsonObject(emptyMap()))

    private fun headerMap(element: JsonElement?): Map<String, String> {
        val obj = element as? JsonObject ?: return emptyMap()
        return obj.mapNotNull { (key, value) ->
            val text = (value as? JsonPrimitive)?.contentOrNull
            if (text != null && key.isNotBlank()) key to text else null
        }.toMap()
    }

    private fun audioMedia(raw: String): Streamable.Media {
        val obj = parseObject(raw)
        val url = obj["url"]?.jsonPrimitive?.contentOrNull
        if (url.isNullOrBlank() || !url.startsWith("http")) {
            throw ClientException.NotSupported("Nalivy Core: empty audio address")
        }
        val headers = headerMap(obj["headers"])
        val codec = obj["codec"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val source = Streamable.Source.Http(
            request = url.toGetRequest(headers),
            type = Streamable.SourceType.Progressive,
            quality = qualityFor(codec),
            title = if (codec.isBlank()) "Nalivy Core" else "Nalivy Core · $codec"
        )
        return source.toMedia()
    }

    // Real quality label: FLAC highest, then AAC/MP3, then Opus. Combine reads the source
    // title and this value to know when a lossy answer can be replaced by FLAC elsewhere.
    private fun qualityFor(codec: String): Int = when (codec.trim().lowercase(Locale.ROOT)) {
        "flac" -> 100
        "aac", "m4a", "mp3", "mp4", "mp4-container" -> 60
        "opus" -> 50
        else -> 100
    }

    private fun downloadMedia(raw: String): Streamable.Media {
        val array = runCatching { json.parseToJsonElement(raw) as? JsonArray }.getOrNull()
            ?: JsonArray(emptyList())
        val sources = array.mapNotNull { element ->
            val obj = element as? JsonObject ?: return@mapNotNull null
            val url = obj["url"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            if (!url.startsWith("http")) return@mapNotNull null
            val headers = headerMap(obj["headers"])
            val provider = obj["provider"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val format = obj["format"]?.jsonPrimitive?.contentOrNull.orEmpty()
            val title = listOf(provider, format).filter { it.isNotBlank() }
                .joinToString(" · ").ifBlank { "Nalivy Core" }
            Streamable.Source.Http(
                request = url.toGetRequest(headers),
                type = Streamable.SourceType.Progressive,
                quality = qualityFor(format.ifBlank { provider }),
                title = title
            )
        }
        if (sources.isEmpty()) throw ClientException.NotSupported("Nalivy Core: no download file")
        return Streamable.Media.Server(sources, false)
    }

    private fun sha1(text: String): String {
        val digest = MessageDigest.getInstance("SHA-1").digest(text.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
    }

    companion object {
        const val STREAM_PREFIX = "nalivy-stream:"
        const val STORE_PREFIX = "nc_store_"
        const val ENGINE_ADAPTIVE = "Nuvola Adaptive"
        const val ENGINE_HQ = "Nuvola HQ"
        const val ENGINE_LOSSY = "Nuvola Lossy"
        const val AUDIO_BUDGET_MS = 18000L
        const val DOWNLOAD_BUDGET_MS = 26000L
        const val DURATION_LOOKUP_MS = 2200L

        /**
         * Lane order sent to main.js as the optional "laneOrder" setting. Fastest lanes first.
         * HQ-first engines: Nalivy Neptune first (instant miss for other artists), then NetEase
         * FLAC (~0.5-2 s), Deezer FLAC (Eclipse manifests) and Tido HQ (Tidal catalogue,
         * Monochrome fallback); lossy rescue after them (JioSaavn ~0.5-1.5 s, NetEase,
         * Deezer, YouTube Music, Tido), so no lossy lane uses the HQ budget before a FLAC answer.
         * Lossy engines: JioSaavn AAC/MP3 (~0.5-1.5 s), NetEase 320, Deezer MP3 320,
         * YouTube Music (Opus), Tido lossy.
         */
        fun laneOrderFor(engine: String?): String {
            val e = engine.orEmpty().lowercase(Locale.ROOT)
            return if (e.contains("lossy") || e.contains("colibr"))
                "jiosaavn,netease-lossy,deezer-lossy,youtube,tido-lossy"
            else
                "neptune,netease-hq,deezer-hq,arcod-hq,tido-hq,jiosaavn,netease-lossy,deezer-lossy,youtube,tido-lossy"
        }

        /** Echo stream_quality value -> Nalivy engine. Echo default is medium. */
        fun engineForEchoQuality(quality: String?): String = when (quality?.lowercase(Locale.ROOT)) {
            "highest" -> ENGINE_HQ
            "lowest" -> ENGINE_LOSSY
            else -> ENGINE_ADAPTIVE
        }
    }
}
