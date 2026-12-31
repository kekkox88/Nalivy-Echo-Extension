package dev.brahmkshatriya.echo.extension.nalivycore

import dev.brahmkshatriya.echo.common.MusicExtension
import dev.brahmkshatriya.echo.common.clients.AlbumClient
import dev.brahmkshatriya.echo.common.clients.ArtistClient
import dev.brahmkshatriya.echo.common.clients.ExtensionClient
import dev.brahmkshatriya.echo.common.clients.FollowClient
import dev.brahmkshatriya.echo.common.clients.HomeFeedClient
import dev.brahmkshatriya.echo.common.clients.LibraryFeedClient
import dev.brahmkshatriya.echo.common.clients.PlaylistClient
import dev.brahmkshatriya.echo.common.clients.SearchFeedClient
import dev.brahmkshatriya.echo.common.clients.TrackClient
import dev.brahmkshatriya.echo.common.helpers.ClientException
import dev.brahmkshatriya.echo.common.helpers.PagedData
import dev.brahmkshatriya.echo.common.helpers.WebViewClient
import dev.brahmkshatriya.echo.common.models.Album
import dev.brahmkshatriya.echo.common.models.Artist
import dev.brahmkshatriya.echo.common.models.EchoMediaItem
import dev.brahmkshatriya.echo.common.models.Feed
import dev.brahmkshatriya.echo.common.models.Feed.Companion.toFeed
import dev.brahmkshatriya.echo.common.models.Feed.Companion.toFeedData
import dev.brahmkshatriya.echo.common.models.ImageHolder.Companion.toImageHolder
import dev.brahmkshatriya.echo.common.models.NetworkConnection
import dev.brahmkshatriya.echo.common.models.NetworkRequest.Companion.toGetRequest
import dev.brahmkshatriya.echo.common.models.Playlist
import dev.brahmkshatriya.echo.common.models.Shelf
import dev.brahmkshatriya.echo.common.models.Streamable
import dev.brahmkshatriya.echo.common.models.Streamable.Media.Companion.toMedia
import dev.brahmkshatriya.echo.common.models.Track
import dev.brahmkshatriya.echo.common.providers.GlobalSettingsProvider
import dev.brahmkshatriya.echo.common.providers.MusicExtensionsProvider
import dev.brahmkshatriya.echo.common.providers.NetworkConnectionProvider
import dev.brahmkshatriya.echo.common.providers.WebViewClientProvider
import dev.brahmkshatriya.echo.common.settings.Setting
import dev.brahmkshatriya.echo.common.settings.SettingList
import dev.brahmkshatriya.echo.common.settings.SettingSwitch
import dev.brahmkshatriya.echo.common.settings.Settings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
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
 * Nalivy Core for Echo Neptune: one extension for audio, podcasts and Spotify metadata.
 *
 * Audio: it runs the Nalivy Core script (main.js, same code as Nalivy Modular Edition) on Rhino
 * and exposes its approved sources: Deezer (Eclipse personal manifests), Arcod (HQ FLAC),
 * Tido (Tidal catalogue, Monochrome fallback), NetEase, JioSaavn and YouTube Music.
 * YouTube Video is off: Echo Neptune has no pipe extractor.
 *
 * Podcasts (2.0): RSS/Atom shows from the iTunes directory and the Apple Podcasts top list.
 * A show is an Echo Playlist (id "show:..."), an episode is an Echo Track (id "ep:...") whose
 * audio is the publisher's direct enclosure URL. Followed shows are stored in the settings.
 * Podcast shelves in Home and Search can be turned off or moved to the top of Home.
 *
 * Spotify metadata (2.0): login uses Echo's login WebView; the sp_dc session cookie is stored in
 * the extension settings and exchanged for a bearer token of the Spotify Web API. Search,
 * playlists, tracks, albums and artists come from Spotify. Podcast shows/episodes that Spotify
 * returns cannot play through the audio lanes, so they are filtered out and empty shelves
 * disappear. Every music track plays through the Nalivy Core audio lanes (main.js).
 *
 * When Spotify metadata is off or not available, search falls back to candidate splits of the
 * query, which also keeps Combine working when Nalivy Core is used as a stream extension.
 */
class NalivyCoreExtension : ExtensionClient, SearchFeedClient, HomeFeedClient, LibraryFeedClient,
    PlaylistClient, AlbumClient, ArtistClient, TrackClient, FollowClient,
    GlobalSettingsProvider, NetworkConnectionProvider, WebViewClientProvider, MusicExtensionsProvider {

    private val json = Json
    private val logger: Logger = Logger.getLogger("NalivyCore")
    private var settings: Settings? = null
    private var globalSettings: Settings? = null

    @Volatile
    private var networkConnection: NetworkConnection = NetworkConnection.Unmetered

    private var webViewClient: WebViewClient? = null

    // --- MusicExtensionsProvider ---
    override val requiredMusicExtensions: List<String> = emptyList()
    private val extensionsFlow = MutableStateFlow<List<MusicExtension>?>(null)

    override fun setMusicExtensions(extensions: List<MusicExtension>) {
        extensionsFlow.value = extensions.filter { it.id != "nalivy_core" && it.isEnabled }
    }

    private suspend fun awaitExtensions(): List<MusicExtension> =
        extensionsFlow.first { it != null }!!
    // Bounded LRU of shows seen in this session (show id -> Show). Touched from IO threads.
    private val shows = object : LinkedHashMap<String, Show>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Show>?): Boolean = size > 200
    }

    override fun setNetworkConnection(networkConnection: NetworkConnection) {
        this.networkConnection = networkConnection
    }

    override fun setWebViewClient(webViewClient: WebViewClient) {
        this.webViewClient = webViewClient
    }

    // Bounded LRU of confirmed candidate durations (title|artist -> ms).
    private val durationCache = object : LinkedHashMap<String, Long>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Long>?): Boolean = size > 64
    }
    // Negative cache of candidate duration misses (title|artist -> until, 60 s), bounded.
    private val durationMiss = object : LinkedHashMap<String, Long>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Long>?): Boolean = size > 128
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

    override suspend fun getSettingItems(): List<Setting> {
        val extensions = runCatching { withTimeoutOrNull(3000) { awaitExtensions() } }.getOrNull().orEmpty()
        val extIdsRaw = extensions.map { it.id }
        val extNamesRaw = extensions.map { it.name }
        val extIds = if (extIdsRaw.isNotEmpty()) extIdsRaw else listOf("builtin")
        val extNames = if (extNamesRaw.isNotEmpty()) extNamesRaw else listOf("None (audio and podcasts only)")
        val metadataSetting = SettingList(
            "Metadata Extension",
            "metadataExtension",
            "Extension used for search, Home, Library, playlists, albums, artists and tracks. Built-in uses no music metadata: search falls back to title and artist candidates. Choose another installed extension (for example echo-spotify-extension) for music metadata. Audio still comes from Nalivy Core.",
            extNames,
            extIds,
            0
        )
        return listOf(metadataSetting) + listOf(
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
        SettingSwitch(
            "Podcasts in Home and Search", "podcasts",
            "Adds RSS podcast shows (iTunes directory, Apple Podcasts top list) to Home, Search and Library. Followed shows are kept in this extension.",
            true
        ),
        SettingSwitch("Podcasts at the top of Home", "podcastTop", "Show podcast shelves before the music shelves in Home. Off: after the music.", false),
        SettingSwitch("Debug log", "debugLogs", "Writes extra diagnostic lines to the log.", false)
    )
    }

    private fun settingBool(key: String, default: Boolean): Boolean =
        runCatching { settings?.getBoolean(key) ?: default }.getOrDefault(default)

    private fun followEchoQuality(): Boolean = settings?.getBoolean("followEchoQuality") == true
    private fun podcastsEnabled(): Boolean = settingBool("podcasts", true)
    private fun podcastsAtTop(): Boolean = settingBool("podcastTop", false)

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
            "podcasts" -> (s?.getBoolean("podcasts") ?: true).toString()
            "podcastTop" -> (s?.getBoolean("podcastTop") ?: false).toString()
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

@Suppress("UNCHECKED_CAST")
    private suspend inline fun <reified T> MusicExtension.client(): T {
        return instance.value().getOrThrow() as T
    }

    private fun debugEnabled(): Boolean = settings?.getBoolean("debugLogs") == true

    private suspend fun externalMetadata(): MusicExtension? {
        val id = settings?.getString("metadataExtension")?.takeIf { it.isNotBlank() } ?: "builtin"
        if (id == "builtin") return null
        val exts = runCatching { withTimeoutOrNull(3000) { awaitExtensions() } }.getOrNull().orEmpty()
        return exts.find { it.id == id || it.name == id }
    }

    // Login removed: Spotify metadata is read-only (public token). Combine gets Spotify metadata
    // from the dedicated Spotify extension; Nalivy Core is used here as an audio stream source.

    private fun mergeExternalFeed(extFeed: Feed<Shelf>, staticShelves: List<Shelf>, atTop: Boolean): Feed<Shelf> {
        if (staticShelves.isEmpty()) return extFeed
        return Feed(extFeed.tabs) { tab ->
            val data = extFeed.getPagedData(tab)
            val extShelves = runCatching { data.pagedData.loadAll() }.getOrElse { emptyList() }
            val merged = CoreFilters.mergeShelves(extShelves, staticShelves, atTop)
            Feed.Data(PagedData.Single { merged }, data.buttons, data.background)
        }
    }


    // ── Podcasts: storage and mapping ─────────────────────────────────────────────

    private fun followedShows(): List<Show> {
        val raw = runCatching { settings?.getString("followed") }.getOrNull().orEmpty()
        if (raw.isBlank()) return emptyList()
        val array = runCatching { json.parseToJsonElement(raw) as? JsonArray }.getOrNull() ?: return emptyList()
        return array.mapNotNull { item ->
            val obj = item as? JsonObject ?: return@mapNotNull null
            val feed = obj["feed"]?.jsonPrimitive?.contentOrNull.orEmpty()
            if (!feed.startsWith("http")) return@mapNotNull null
            Show(
                feedUrl = feed,
                title = obj["title"]?.jsonPrimitive?.contentOrNull.orEmpty().ifBlank { "Podcast" },
                author = obj["author"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                artwork = obj["art"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                description = obj["desc"]?.jsonPrimitive?.contentOrNull.orEmpty()
            )
        }
    }

    private fun saveFollowed(list: List<Show>) {
        val array = JsonArray(list.distinctBy { it.feedUrl }.map { show ->
            buildJsonObject {
                put("feed", JsonPrimitive(show.feedUrl))
                put("title", JsonPrimitive(show.title))
                put("author", JsonPrimitive(show.author))
                put("art", JsonPrimitive(show.artwork))
                put("desc", JsonPrimitive(show.description.take(1000)))
            }
        })
        runCatching { settings?.putString("followed", array.toString()) }
    }

    private fun showPlaylist(show: Show): Playlist {
        synchronized(shows) { shows[RssFeed.showId(show.feedUrl)] = show }
        return Playlist(
            id = RssFeed.showId(show.feedUrl),
            title = show.title,
            isEditable = false,
            isPrivate = false,
            cover = show.artwork.takeIf { it.startsWith("http") }?.toImageHolder(crop = true),
            authors = listOf(Artist(id = "podcast-author:" + RssFeed.sha1(show.author.lowercase()), name = show.author.ifBlank { "Podcast" }, isFollowable = false, isSaveable = false, isLikeable = false)),
            description = show.description.take(2000),
            isFollowable = true,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf(
                "feed" to show.feedUrl,
                "showTitle" to show.title,
                "showAuthor" to show.author,
                "showArt" to show.artwork,
                "showDesc" to show.description.take(1000)
            )
        )
    }

    private fun showOf(playlist: Playlist): Show {
        synchronized(shows) { shows[playlist.id] }?.let { return it }
        RssFeed.showFromPlaylistId(playlist.id, playlist.extras)?.let {
            synchronized(shows) { shows[playlist.id] = it }
            return it
        }
        throw IllegalStateException("Nalivy Core: show feed not found. Search the show again.")
    }

    private fun episodeTrack(show: Show, episode: Episode): Track = Track(
        id = episode.id,
        title = episode.title,
        type = Track.Type.Podcast,
        artists = listOf(Artist(id = RssFeed.showId(show.feedUrl), name = show.title, isFollowable = false, isSaveable = false, isLikeable = false)),
        cover = episode.artwork.takeIf { it.startsWith("http") }?.toImageHolder(crop = true),
        duration = episode.durationMs.takeIf { it > 0 },
        extras = mapOf(
            "feed" to show.feedUrl,
            "show" to show.title,
            "enc" to episode.enclosure,
            "mime" to episode.mime,
            "desc" to episode.description.take(1500),
            "published" to episode.published.take(64)
        ),
        isFollowable = false,
        isSaveable = false,
        isLikeable = false
    )

    private fun episodeStreamTrack(track: Track): Track {
        if (track.streamables.any { it.extras["nc_podcast"] == "true" || it.extras["url"]?.startsWith("http") == true }) return track
        val url = track.extras["enc"]?.takeIf { it.startsWith("http") }
            ?: throw ClientException.NotSupported("Nalivy Core: episode audio URL is missing. Reload the show.")
        val streamable = Streamable.server(
            id = PODCAST_STREAM_PREFIX + RssFeed.sha1(url),
            quality = 30,
            title = "RSS",
            extras = mapOf("url" to url, "nc_podcast" to "true", "mime" to track.extras["mime"].orEmpty())
        )
        return track.copy(streamables = listOf(streamable))
    }

    private fun showShelf(id: String, title: String, list: List<Show>): Shelf =
        Shelf.Lists.Items(
            id = id,
            title = title,
            list = list.map { showPlaylist(it) },
            type = Shelf.Lists.Type.Linear
        )

    private fun countryCode(): String {
        val raw = runCatching { settings?.getString("country") }.getOrNull().orEmpty().trim().lowercase()
        if (raw.length == 2) return raw
        val fromLocale = Locale.getDefault().country.orEmpty().lowercase()
        return if (fromLocale.length == 2) fromLocale else "us"
    }

    private fun podcastHomeShelves(): List<Shelf> {
        val followed = followedShows()
        val shelves = ArrayList<Shelf>()
        if (followed.isNotEmpty()) shelves.add(showShelf("podcast_followed", "I tuoi podcast", followed))
        // Home must never be empty: when nothing is followed, show the Apple Podcasts top list.
        val popular = if (followed.size >= 6) emptyList()
        else runCatching { RssFeed.topShows(countryCode()) }.getOrElse { emptyList() }
        if (popular.isNotEmpty()) shelves.add(showShelf("podcast_popular", "Podcast popolari", popular))
        return shelves
    }

    private fun podcastSearchShelves(term: String): List<Shelf> {
        val found = runCatching { RssFeed.searchDirectory(term, 25, 5000) }.getOrElse { emptyList() }
        if (found.isEmpty()) return emptyList()
        return listOf(
            Shelf.Lists.Items(
                id = "podcast_shows",
                title = "Podcast",
                list = found.map { showPlaylist(it) },
                subtitle = "Tocca uno show per vedere gli episodi",
                type = Shelf.Lists.Type.Linear
            )
        )
    }

    // ── HomeFeedClient / LibraryFeedClient ────────────────────────────────────────

    override suspend fun loadHomeFeed(): Feed<Shelf> = withContext(Dispatchers.IO) {
        val ext = externalMetadata()
        if (ext != null) {
            val extFeed = runCatching { ext.client<HomeFeedClient>().loadHomeFeed() }.getOrNull()
                ?: return@withContext Feed(emptyList()) { emptyList<Shelf>().toFeedData() }
            val podcasts = if (podcastsEnabled()) runCatching { podcastHomeShelves() }.getOrElse { emptyList() } else emptyList()
            if (podcasts.isEmpty()) return@withContext extFeed
            return@withContext mergeExternalFeed(extFeed, podcasts, podcastsAtTop())
        }
        val podcasts = if (podcastsEnabled()) runCatching { podcastHomeShelves() }.getOrElse { emptyList() } else emptyList()
        val music = emptyList<Shelf>()
        val shelves = CoreFilters.mergeShelves(music, podcasts, podcastsAtTop())
        Feed(emptyList()) { shelves.toFeedData() }
    }

    override suspend fun loadLibraryFeed(): Feed<Shelf> = withContext(Dispatchers.IO) {
        val ext = externalMetadata()
        val podcastShelves = if (podcastsEnabled()) {
            val followed = followedShows()
            if (followed.isNotEmpty()) listOf(showShelf("podcast_followed", "I tuoi podcast", followed)) else emptyList()
        } else emptyList()
        if (ext != null) {
            val extFeed = runCatching { ext.client<LibraryFeedClient>().loadLibraryFeed() }.getOrNull()
                ?: return@withContext Feed(emptyList()) { emptyList<Shelf>().toFeedData() }
            if (podcastShelves.isEmpty()) return@withContext extFeed
            return@withContext mergeExternalFeed(extFeed, podcastShelves, podcastsAtTop())
        }
        val shelves = ArrayList<Shelf>()
        shelves.addAll(podcastShelves)
        Feed(emptyList()) { shelves.toFeedData() }
    }

    // ── SearchFeedClient ──────────────────────────────────────────────────────────

    override suspend fun loadSearchFeed(query: String): Feed<Shelf> = withContext(Dispatchers.IO) {
        val text = query.trim()
        if (text.isEmpty()) return@withContext emptyList<Shelf>().toFeed()
        if (text.startsWith("http://") || text.startsWith("https://")) {
            val show = runCatching { RssFeed.load(text).first }.getOrNull()
                ?: return@withContext emptyList<Shelf>().toFeed()
            return@withContext listOf<Shelf>(showShelf("podcast_url", "Podcast", listOf(show))).toFeed()
        }
        val ext = externalMetadata()
        val podcastShelves = if (podcastsEnabled()) runCatching { podcastSearchShelves(text) }.getOrElse { emptyList() } else emptyList()
        if (ext != null) {
            val extFeed = runCatching { ext.client<SearchFeedClient>().loadSearchFeed(text) }.getOrNull()
            if (extFeed == null) {
                if (podcastShelves.isNotEmpty()) return@withContext podcastShelves.toFeed()
                return@withContext emptyList<Shelf>().toFeed()
            }
            if (podcastShelves.isEmpty()) return@withContext extFeed
            return@withContext mergeExternalFeed(extFeed, podcastShelves, podcastsAtTop())
        }
        val podcasts = podcastShelves
        val music = emptyList<Shelf>()
        val shelves = CoreFilters.mergeShelves(music, podcasts, podcastsAtTop())
        if (shelves.isNotEmpty()) return@withContext shelves.toFeed()
        // Fallback (Combine stream search / no Spotify login): candidate splits of the query.
        candidateFeed(text)
    }

    private fun candidateFeed(text: String): Feed<Shelf> {
        val words = text.split(Regex("\\s+")).filter { it.isNotBlank() }
        val pairs = mutableListOf<Pair<String, String>>()
        if (words.size == 1) {
            pairs.add(words[0] to "")
        } else {
            val maxArtistWords = minOf(6, words.size - 1)
            for (k in 1..maxArtistWords) {
                val title = words.subList(0, words.size - k).joinToString(" ")
                val artist = words.subList(words.size - k, words.size).joinToString(" ")
                pairs.add(title to artist)
            }
        }
        val durations = durationsFor(text, pairs)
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
            else listOf(Artist(id = "nalivy-artist:" + sha1(artist), name = artist, isFollowable = false, isSaveable = false, isLikeable = false)),
            duration = durationMs.takeIf { it > 0 },
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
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

    private fun recentDurationMiss(title: String, artist: String): Boolean {
        if (title.isBlank() || artist.isBlank()) return false
        synchronized(durationMiss) {
            val until = durationMiss[durationKey(title, artist)] ?: return false
            return until > System.currentTimeMillis()
        }
    }

    private fun rememberDurationMiss(title: String, artist: String) {
        if (title.isBlank() || artist.isBlank()) return
        synchronized(durationMiss) { durationMiss[durationKey(title, artist)] = System.currentTimeMillis() + 60_000L }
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
            else if (pair.first.isNotBlank() && pair.second.isNotBlank() && !recentDurationMiss(pair.first, pair.second)) missing.add(i)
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
            } else {
                rememberDurationMiss(pairs[i].first, pairs[i].second)
            }
        }
        return out.toList()
    }

    // ── PlaylistClient / AlbumClient / ArtistClient ───────────────────────────────

    override suspend fun loadPlaylist(playlist: Playlist): Playlist = withContext(Dispatchers.IO) {
        if (playlist.id.startsWith(CoreFilters.PODCAST_SHOW_PREFIX)) {
            val show = showOf(playlist)
            val (loaded, _) = runCatching { RssFeed.load(show.feedUrl) }.getOrElse { return@withContext playlist }
            val merged = loaded.copy(
                title = loaded.title.ifBlank { show.title },
                author = loaded.author.ifBlank { show.author },
                artwork = loaded.artwork.ifBlank { show.artwork },
                description = loaded.description.ifBlank { show.description }
            )
            return@withContext showPlaylist(merged)
        }
        val ext = externalMetadata()
        if (ext != null) {
            return@withContext runCatching { ext.client<PlaylistClient>().loadPlaylist(playlist) }.getOrNull() ?: playlist
        }
        playlist
    }

    override suspend fun loadTracks(playlist: Playlist): Feed<Track> = withContext(Dispatchers.IO) {
        if (playlist.id.startsWith(CoreFilters.PODCAST_SHOW_PREFIX)) {
            val show = showOf(playlist)
            val (loaded, episodes) = RssFeed.load(show.feedUrl)
            val tracks = episodes.map { episodeTrack(loaded, it) }
            Feed(emptyList()) { tracks.toFeedData() }
        } else {
            val ext = externalMetadata()
            if (ext != null) {
                val result = runCatching { ext.client<PlaylistClient>().loadTracks(playlist) }.getOrNull()
                return@withContext result ?: emptyList<Track>().toFeed()
            }
            return@withContext emptyList<Track>().toFeed()
        }
    }

    override suspend fun loadFeed(playlist: Playlist): Feed<Shelf>? {
        val ext = externalMetadata() ?: return null
        return runCatching { ext.client<PlaylistClient>().loadFeed(playlist) }.getOrNull()
    }

    override suspend fun loadAlbum(album: Album): Album = withContext(Dispatchers.IO) {
        val ext = externalMetadata()
        if (ext != null) {
            return@withContext runCatching { ext.client<AlbumClient>().loadAlbum(album) }.getOrNull() ?: album
        }
        album
    }

    override suspend fun loadTracks(album: Album): Feed<Track> = withContext(Dispatchers.IO) {
        val ext = externalMetadata()
        if (ext != null) {
            val result = runCatching { ext.client<AlbumClient>().loadTracks(album) }.getOrNull()
            return@withContext result ?: emptyList<Track>().toFeed()
        }
        return@withContext emptyList<Track>().toFeed()
    }

    override suspend fun loadFeed(album: Album): Feed<Shelf>? {
        val ext = externalMetadata() ?: return null
        return runCatching { ext.client<AlbumClient>().loadFeed(album) }.getOrNull()
    }

    override suspend fun loadArtist(artist: Artist): Artist = withContext(Dispatchers.IO) {
        val ext = externalMetadata()
        if (ext != null) {
            return@withContext runCatching { ext.client<ArtistClient>().loadArtist(artist) }.getOrNull() ?: artist
        }
        artist
    }

    override suspend fun loadFeed(artist: Artist): Feed<Shelf> = withContext(Dispatchers.IO) {
        val ext = externalMetadata()
        if (ext != null) {
            return@withContext runCatching { ext.client<ArtistClient>().loadFeed(artist) }
                .getOrElse { Feed(emptyList()) { emptyList<Shelf>().toFeedData() } }
        }
        val shelves = emptyList<Shelf>()
        Feed(emptyList()) { shelves.toFeedData() }
    }

    // Playlist edits removed: no internal Spotify login. Combine uses the Spotify extension for edits.

    // ── FollowClient: podcast shows only (Spotify items are not followable here) ──

    override suspend fun isFollowing(item: EchoMediaItem): Boolean {
        val ext = externalMetadata()
        if (ext != null && !(item is Playlist && item.id.startsWith(CoreFilters.PODCAST_SHOW_PREFIX))) {
            return runCatching { ext.client<FollowClient>().isFollowing(item) }.getOrDefault(false)
        }
        return item is Playlist && followedShows().any { RssFeed.showId(it.feedUrl) == item.id }
    }

    override suspend fun followItem(item: EchoMediaItem, shouldFollow: Boolean) {
        val ext = externalMetadata()
        if (ext != null && !(item is Playlist && item.id.startsWith(CoreFilters.PODCAST_SHOW_PREFIX))) {
            runCatching { ext.client<FollowClient>().followItem(item, shouldFollow) }
            return
        }
        if (item !is Playlist) return
        val current = followedShows().filterNot { RssFeed.showId(it.feedUrl) == item.id }.toMutableList()
        if (shouldFollow) {
            val show = synchronized(shows) { shows[item.id] } ?: RssFeed.showFromPlaylistId(item.id, item.extras) ?: Show(
                feedUrl = item.extras["feed"].orEmpty(),
                title = item.title,
                author = item.authors.firstOrNull()?.name.orEmpty(),
                artwork = "",
                description = ""
            )
            if (show.feedUrl.startsWith("http")) current.add(0, show)
        }
        saveFollowed(current)
    }

    override suspend fun getFollowersCount(item: EchoMediaItem): Long? {
        val ext = externalMetadata() ?: return null
        if (item is Playlist && item.id.startsWith(CoreFilters.PODCAST_SHOW_PREFIX)) return null
        return runCatching { ext.client<FollowClient>().getFollowersCount(item) }.getOrNull()
    }

    // ── TrackClient ───────────────────────────────────────────────────────────────

    override suspend fun loadTrack(track: Track, isDownload: Boolean): Track {
        if (CoreFilters.isPodcastEpisode(track)) return episodeStreamTrack(track)
        if (track.streamables.any { it.id.startsWith(STREAM_PREFIX) }) return track
        val base = runCatching {
            val ext = externalMetadata()
            if (ext != null) ext.client<TrackClient>().loadTrack(track, false) else track
        }.getOrDefault(track)
        val title = base.extras["nc_title"]?.takeIf { it.isNotBlank() } ?: base.title
        val artistRaw = base.extras["nc_artist"]?.takeIf { it.isNotBlank() }
            ?: base.artists.firstOrNull()?.name.orEmpty()
        val artist = artistRaw.substringBefore(",").trim().ifBlank { "Unknown Artist" }
        val uri = base.extras["nc_uri"] ?: base.extras["uri"] ?: ""
        val extras = linkedMapOf(
            "nc_title" to title,
            "nc_artist" to artist,
            "nc_uri" to uri
        )
        base.album?.title?.let { extras["nc_album"] = it }
        base.duration?.let { extras["nc_durationMs"] = it.toString() }
        base.isrc?.let { extras["nc_isrc"] = it }
        val streamable = Streamable.server(
            id = STREAM_PREFIX + sha1(title + "|" + artist + "|" + uri),
            quality = 100,
            title = "Nalivy Core",
            extras = extras
        )
        return base.copy(streamables = listOf(streamable))
    }

    override suspend fun loadStreamableMedia(streamable: Streamable, isDownload: Boolean): Streamable.Media {
        val direct = streamable.extras["url"]?.trim().orEmpty()
        if (streamable.extras["nc_podcast"] == "true" || direct.startsWith("http://") || direct.startsWith("https://")) {
            if (!direct.startsWith("http://") && !direct.startsWith("https://")) {
                throw ClientException.NotSupported("Nalivy Core: episode audio URL is missing")
            }
            val source = Streamable.Source.Http(
                request = direct.toGetRequest(),
                type = Streamable.SourceType.Progressive,
                quality = 30,
                title = "RSS"
            )
            return source.toMedia()
        }
        val normalizedExtras = linkedMapOf<String, String>().apply {
            putAll(streamable.extras)
            val t = streamable.extras["nc_title"]?.takeIf { it.isNotBlank() } ?: streamable.title
            if (!t.isNullOrBlank()) put("nc_title", t)
            val a = streamable.extras["nc_artist"]?.takeIf { it.isNotBlank() }?.substringBefore(",")?.trim()
            if (!a.isNullOrBlank()) put("nc_artist", a)
        }
        val payload = payloadJson(normalizedExtras, isDownload).toString()
        val raw = withContext(Dispatchers.IO) {
            if (isDownload) js.downloadSource(payload) else js.audioSource(payload)
        } ?: throw ClientException.NotSupported("Nalivy Core: no audio found for this song")
        return if (isDownload) downloadMedia(raw) else audioMedia(raw)
    }

    override suspend fun loadFeed(track: Track): Feed<Shelf>? {
        val ext = externalMetadata() ?: return null
        return runCatching { ext.client<TrackClient>().loadFeed(track) }.getOrNull()
    }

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
        const val PODCAST_STREAM_PREFIX = "nalivy-rss:"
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
         * FLAC (~0.5-2 s), Deezer FLAC (Eclipse manifests), Arcod and Tido HQ (Tidal catalogue,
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
