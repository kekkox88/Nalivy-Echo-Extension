package dev.brahmkshatriya.echo.extension.nalivycore

import dev.brahmkshatriya.echo.common.helpers.Page
import dev.brahmkshatriya.echo.common.helpers.PagedData
import dev.brahmkshatriya.echo.common.models.Album
import dev.brahmkshatriya.echo.common.models.Artist
import dev.brahmkshatriya.echo.common.models.Date
import dev.brahmkshatriya.echo.common.models.ImageHolder.Companion.toImageHolder
import dev.brahmkshatriya.echo.common.models.Playlist
import dev.brahmkshatriya.echo.common.models.Shelf
import dev.brahmkshatriya.echo.common.helpers.WebViewRequest
import dev.brahmkshatriya.echo.common.models.NetworkRequest
import dev.brahmkshatriya.echo.common.models.Track
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import dev.brahmkshatriya.echo.common.models.EchoMediaItem
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale

private const val PUBLIC_EMBED_URL = "https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M"
private const val PUBLIC_BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
private const val GRAPHQL_URL = "https://api-partner.spotify.com/pathfinder/v2/query"
// Hashes and operation names from the Nalivy Web Player snapshot (gql-ops.json, Oct 2026).
// Checked live on 2026-12-30: all answers HTTP 200 with the public embed token.
private const val HASH_TRACK = "a8ef9e9f02b836feb0da3003c31dbb30decc6f4b473ef89ca88c882386d668de"
private const val HASH_ALBUM = "11c9cad9cb24c4f9e25ef9456f68621cfd6006a90f679e729c1d2f2fd70dfe16"
private const val HASH_PLAYLIST = "21ea11a6ac75a5f3e01fd365d29c18e0a4a8b7dc09f89bbb5d73910190c6acaf"
private const val HASH_ARTIST = "9f8134ef565e78621f1e1793555bd6633c5ac144ae0f89604ed3ae3f80b3c8e6"
private const val HASH_SEARCH_TRACKS = "b02683192a98dde7966b5e6655a79eeb62713eab703eda9902c932818dd52751"
private const val HASH_SEARCH_ARTISTS = "7bf95d754fdbe32c8b161fbbe54d1ae50974900df4dce4c8f1afcbcad153224d"
private const val HASH_SEARCH_ALBUMS = "202cb3305e31e5a0767ba7925f28bd728cf8f8b0217e6da43909056071cd70e9"
private const val HASH_SEARCH_PLAYLISTS = "d520014e748f9ea44f7707d8df1819867ac1205e8b7f3e28f22fe5fc858921b1"
private const val HASH_HOME = "5fb7da7a03ee2776c0670856609cb85a189a3cecc36cc160b91cde79063b9cf1"
private const val HASH_PROFILE = "08ffb4730af3746e04a8301396f20875dbbce10c75243803091a9274eacc8ac0"
private const val HASH_LIBRARY = "390c78e5b951029bad359785e69b07b536a509c581cbcd0aded5e5067f187455"
private const val HASH_MUTATE = "b907ad6b088d5bf7680fa81198996d58398c2d55dfcdf59fcc959e0be98a418a"
private const val WEB_PLAYER_CLIENT_ID = "d8a5ed958d274c2e8ee717e6a4b0971d"
private const val FALLBACK_APP_VERSION = "1.3.17.1053.g3871686bc9cc"

private fun JsonObject.str(key: String): String = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()
private fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
private fun JsonObject.arr(key: String): JsonArray? = this[key] as? JsonArray
private fun JsonObject.bool(key: String): Boolean = (this[key] as? JsonPrimitive)?.booleanOrNull == true
private fun JsonObject.long(key: String): Long = (this[key] as? JsonPrimitive)?.contentOrNull?.toLongOrNull() ?: 0L

/** Pure JSON -> Echo model mapping for Spotify Web API objects. No network, easy to test. */
object SpotifyMapper {
    fun bare(id: String): String = id.substringAfterLast(':')

    fun image(obj: JsonObject): String =
        obj.arr("images")?.firstOrNull()?.let { (it as? JsonObject)?.str("url").orEmpty() }.orEmpty().trim()

    private fun imageHolder(url: String) = url.takeIf { it.startsWith("http") }?.toImageHolder(crop = true)

    fun artists(obj: JsonObject): List<Artist> =
        obj.arr("artists")?.mapNotNull { el ->
            val a = el as? JsonObject ?: return@mapNotNull null
            val name = a.str("name").trim()
            if (name.isEmpty()) return@mapNotNull null
            val id = a.str("id")
            Artist(
                id = if (id.isBlank()) "spotify:artist:" + RssFeed.sha1(name.lowercase(Locale.ROOT)) else "spotify:artist:$id",
                name = name,
                isFollowable = false,
                isSaveable = false,
                isLikeable = false
            )
        } ?: emptyList()

    fun date(raw: String): Date? {
        val parts = raw.trim().split("-")
        val year = parts.getOrNull(0)?.toIntOrNull() ?: return null
        return Date(year, parts.getOrNull(1)?.toIntOrNull(), parts.getOrNull(2)?.toIntOrNull())
    }

    fun albumType(raw: String): Album.Type = when (raw.lowercase(Locale.ROOT)) {
        "single" -> Album.Type.Single
        "compilation" -> Album.Type.Compilation
        "ep" -> Album.Type.EP
        else -> Album.Type.LP
    }

    fun album(obj: JsonObject): Album? {
        val id = obj.str("id")
        val title = obj.str("name").trim()
        if (id.isBlank() || title.isEmpty()) return null
        return Album(
            id = "spotify:album:$id",
            title = title,
            type = albumType(obj.str("album_type")),
            cover = imageHolder(image(obj)),
            artists = artists(obj),
            trackCount = obj.long("total_tracks").takeIf { it > 0 },
            releaseDate = date(obj.str("release_date")),
            label = obj.str("label").ifBlank { null },
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to "spotify:album:$id")
        )
    }

    fun track(obj: JsonObject, albumOverride: JsonObject? = null): Track? {
        val id = obj.str("id")
        val title = obj.str("name").trim()
        if (id.isBlank() || title.isEmpty()) return null
        val isEpisode = obj.str("type").equals("episode", true)
        val alb = albumOverride ?: obj.obj("album")
        val coverUrl = image(obj).ifBlank { alb?.let { image(it) }.orEmpty() }
        val albumItem = alb?.let {
            val aid = it.str("id")
            val aname = it.str("name").trim()
            if (aid.isBlank() || aname.isEmpty()) null else Album(
                id = "spotify:album:$aid",
                title = aname,
                type = albumType(it.str("album_type")),
                cover = imageHolder(image(it)),
                artists = artists(it),
                releaseDate = date(it.str("release_date")),
                isFollowable = false,
                isSaveable = false,
                isLikeable = false,
                extras = mapOf("uri" to "spotify:album:$aid")
            )
        }
        val uri = (if (isEpisode) "spotify:episode:" else "spotify:track:") + id
        return Track(
            id = uri,
            title = title,
            type = if (isEpisode) Track.Type.Podcast else Track.Type.Song,
            cover = imageHolder(coverUrl),
            artists = artists(obj),
            album = albumItem,
            duration = obj.long("duration_ms").takeIf { it > 0 },
            releaseDate = albumItem?.releaseDate,
            isrc = obj.obj("external_ids")?.str("isrc")?.ifBlank { null },
            albumOrderNumber = obj.long("track_number").takeIf { it > 0 },
            albumDiscNumber = obj.long("disc_number").takeIf { it > 0 },
            isExplicit = obj.bool("explicit"),
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to uri)
        )
    }

    fun playlist(obj: JsonObject): Playlist? {
        val id = obj.str("id")
        val title = obj.str("name").trim()
        if (id.isBlank() || title.isEmpty()) return null
        val isPublic = (obj["public"] as? JsonPrimitive)?.booleanOrNull
        val ownerName = (obj.obj("owner")?.str("display_name").orEmpty().ifBlank { obj.obj("owner")?.str("id").orEmpty() }).trim()
        return Playlist(
            id = "spotify:playlist:$id",
            title = title,
            isEditable = false,
            isPrivate = isPublic == false,
            cover = imageHolder(image(obj)),
            authors = if (ownerName.isEmpty()) emptyList() else listOf(
                Artist(
                    id = "spotify:user:" + RssFeed.sha1(ownerName.lowercase(Locale.ROOT)),
                    name = ownerName,
                    isFollowable = false,
                    isSaveable = false,
                    isLikeable = false
                )
            ),
            trackCount = obj.obj("tracks")?.long("total")?.takeIf { it > 0 },
            description = obj.str("description").trim().ifBlank { null },
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to "spotify:playlist:$id", "type" to "playlist")
        )
    }

    fun artist(obj: JsonObject): Artist? {
        val id = obj.str("id")
        val name = obj.str("name").trim()
        if (id.isBlank() || name.isEmpty()) return null
        val followers = obj.obj("followers")?.long("total") ?: 0L
        return Artist(
            id = "spotify:artist:$id",
            name = name,
            cover = imageHolder(image(obj)),
            subtitle = followers.takeIf { it > 0 }?.let { "$it follower" },
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to "spotify:artist:$id")
        )
    }

    // ── Spotify partner GraphQL (Pathfinder) mapping ───────────────────────────
    // The public embed token is accepted by the partner GraphQL API also where the
    // anonymous Web API now answers 429 (track, album, playlist).

    fun gqlImage(obj: JsonObject?): String {
        val sources = obj?.arr("sources") ?: return ""
        return sources.mapNotNull { it as? JsonObject }
            .filter { it.str("url").startsWith("http") }
            .maxByOrNull { it.long("height") }?.str("url").orEmpty().trim()
    }

    private fun gqlArtists(obj: JsonObject?): List<Artist> =
        obj?.arr("items")?.mapNotNull { el ->
            val a = el as? JsonObject ?: return@mapNotNull null
            val name = a.obj("profile")?.str("name")?.trim().orEmpty()
            if (name.isEmpty()) return@mapNotNull null
            val id = a.str("uri").takeIf { it.startsWith("spotify:artist:") }?.substringAfterLast(':')
                ?.takeIf { it.isNotBlank() } ?: RssFeed.sha1(name.lowercase(Locale.ROOT))
            Artist(
                id = "spotify:artist:$id",
                name = name,
                cover = imageHolder(gqlImage(a.obj("visuals")?.obj("avatarImage"))),
                isFollowable = false,
                isSaveable = false,
                isLikeable = false
            )
        } ?: emptyList()

    private fun gqlDateText(obj: JsonObject?): String {
        val o = obj ?: return ""
        val iso = o.str("isoString")
        if (iso.isNotBlank()) return iso
        val y = o.long("year")
        if (y <= 0L) return ""
        val m = o.long("month")
        val d = o.long("day")
        return if (m > 0 && d > 0) String.format(Locale.ROOT, "%04d-%02d-%02d", y, m, d)
        else if (m > 0) String.format(Locale.ROOT, "%04d-%02d", y, m) else y.toString()
    }

    fun gqlAlbum(obj: JsonObject, fallbackArtists: List<Artist> = emptyList()): Album? {
        val uri = obj.str("uri")
        val id = obj.str("id").ifBlank { uri.substringAfterLast(':') }
        val title = obj.str("name").trim()
        if (id.isBlank() || title.isEmpty()) return null
        val total = obj.obj("tracksV2")?.long("totalCount") ?: obj.obj("tracks")?.long("totalCount") ?: 0L
        return Album(
            id = "spotify:album:$id",
            title = title,
            type = albumType(obj.str("type").ifBlank { obj.str("albumType") }),
            cover = imageHolder(gqlImage(obj.obj("coverArt"))),
            artists = gqlArtists(obj.obj("artists")).ifEmpty { fallbackArtists },
            trackCount = total.takeIf { it > 0 },
            releaseDate = date(gqlDateText(obj.obj("date"))),
            label = obj.str("label").ifBlank { null },
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to "spotify:album:$id")
        )
    }

    fun gqlTrack(obj: JsonObject, albumOverride: Album? = null): Track? {
        val uri = obj.str("uri")
        val title = obj.str("name").trim()
        if (!uri.startsWith("spotify:") || title.isEmpty()) return null
        val artists = gqlArtists(obj.obj("artists"))
        val albumRef = obj.obj("albumOfTrack")
        val album = albumOverride ?: gqlAlbumRef(albumRef, artists)
        val coverUrl = gqlImage(albumRef?.obj("coverArt")).ifBlank { gqlImage(obj.obj("coverArt")) }
        val duration = obj.obj("duration")?.long("totalMilliseconds")
            ?: obj.obj("trackDuration")?.long("totalMilliseconds") ?: 0L
        val rating = obj.obj("contentRating")?.str("label").orEmpty()
        return Track(
            id = uri,
            title = title,
            type = if (uri.startsWith("spotify:episode:")) Track.Type.Podcast else Track.Type.Song,
            cover = imageHolder(coverUrl) ?: album?.cover,
            artists = artists,
            album = album,
            duration = duration.takeIf { it > 0 },
            releaseDate = album?.releaseDate,
            albumOrderNumber = obj.long("trackNumber").takeIf { it > 0 },
            albumDiscNumber = obj.long("discNumber").takeIf { it > 0 },
            isExplicit = rating.equals("EXPLICIT", true) || rating == "1",
            isrc = (obj.obj("externalIds")?.str("isrc")
                ?: obj.obj("external_ids")?.str("isrc")
                ?: obj.str("isrc")).ifBlank { null },
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to uri)
        )
    }

    private fun gqlAlbumRef(obj: JsonObject?, fallbackArtists: List<Artist>): Album? {
        if (obj == null) return null
        val uri = obj.str("uri")
        val id = obj.str("id").ifBlank { uri.substringAfterLast(':') }
        val title = obj.str("name").trim()
        if (id.isBlank() || title.isEmpty()) return null
        val total = obj.obj("tracksV2")?.long("totalCount") ?: obj.obj("tracks")?.long("totalCount") ?: 0L
        return Album(
            id = "spotify:album:$id",
            title = title,
            type = albumType(obj.str("type").ifBlank { obj.str("albumType") }),
            cover = imageHolder(gqlImage(obj.obj("coverArt"))),
            artists = gqlArtists(obj.obj("artists")).ifEmpty { fallbackArtists },
            trackCount = total.takeIf { it > 0 },
            releaseDate = date(gqlDateText(obj.obj("date"))),
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to "spotify:album:$id")
        )
    }

    fun gqlPlaylist(obj: JsonObject): Playlist? {
        val uri = obj.str("uri")
        val title = obj.str("name").trim()
        if (!uri.startsWith("spotify:playlist:") || title.isEmpty()) return null
        val id = uri.substringAfterLast(':')
        val owner = obj.obj("ownerV2")?.obj("data")?.str("name")?.trim().orEmpty()
        // Current GraphQL: images = { items: [ { sources: [...] } ] }; older shape: images = [ ... ].
        val coverObj = obj.obj("images")?.arr("items")?.firstOrNull() as? JsonObject
            ?: obj.arr("images")?.firstOrNull() as? JsonObject
        val cover = gqlImage(coverObj)
        val desc = obj.str("description").replace(Regex("<[^>]*>"), "").trim().ifBlank { null }
        val caps = obj.obj("currentUserCapabilities")
        val editable = caps != null && (caps.bool("canEditItems") || caps.bool("canEditMetadata"))
        return Playlist(
            id = "spotify:playlist:$id",
            title = title,
            isEditable = editable,
            isPrivate = false,
            cover = imageHolder(cover),
            authors = if (owner.isEmpty()) emptyList() else listOf(
                Artist(
                    id = "spotify:user:" + RssFeed.sha1(owner.lowercase(Locale.ROOT)),
                    name = owner,
                    isFollowable = false,
                    isSaveable = false,
                    isLikeable = false
                )
            ),
            trackCount = obj.obj("content")?.long("totalCount")?.takeIf { it > 0 },
            description = desc,
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to "spotify:playlist:$id", "type" to "playlist")
        )
    }

    fun gqlArtist(obj: JsonObject): Artist? {
        val uri = obj.str("uri")
        val name = obj.obj("profile")?.str("name")?.trim().orEmpty()
        if (!uri.startsWith("spotify:artist:") || name.isEmpty()) return null
        val followers = obj.obj("stats")?.long("followers") ?: 0L
        return Artist(
            id = uri,
            name = name,
            cover = imageHolder(gqlImage(obj.obj("visuals")?.obj("avatarImage"))),
            subtitle = followers.takeIf { it > 0 }?.let { "$it follower" },
            isFollowable = false,
            isSaveable = false,
            isLikeable = false,
            extras = mapOf("uri" to uri)
        )
    }
}

/**
 * Spotify metadata through the Web API. Login comes from Echo's login WebView: the sp_dc
 * session cookie is stored in the extension settings.
 *
 * Spotify blocks `open.spotify.com/get_access_token` (403). The bearer token comes from the
 * Web Player page itself, opened in Echo's hidden WebView (WebViewRequest.Evaluate): the page
 * mints its own token and the page hook returns the /api/token answer. The token answer is
 * kept in the extension settings until it expires.
 * No login: public search and explore stay off; podcasts and audio lanes still work.
 */
class SpotifyClient(
    private val cookie: () -> String?,
    private val storedToken: () -> String? = { null },
    private val saveToken: (String?) -> Unit = {},
    private val mint: suspend () -> String? = { null }
) {
    /** A bearer token and its expiry, parsed from a Spotify Web Player /api/token answer. */
    data class WebToken(val access: String, val until: Long, val clientId: String?)

    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    @Volatile private var token: String? = null
    @Volatile private var tokenUntil = 0L
    @Volatile private var failedUntil = 0L
    @Volatile private var loadedStored = false
    private val mintLock = Mutex()
    // Anonymous Web Player token from the public embed page: always available, no login.
    // It permits public Spotify Web API metadata (search, tracks, albums, artists, playlists).
    @Volatile private var publicValue: String? = null
    @Volatile private var publicUntil = 0L
    @Volatile private var publicFailedUntil = 0L
    private val publicLock = Mutex()

    fun loggedIn(): Boolean = !cookie().isNullOrBlank()

    /** Clears the cached token (logout or a new account). */
    @Synchronized
    fun reset() {
        token = null
        tokenUntil = 0L
        failedUntil = 0L
        loadedStored = true
        saveToken(null)
    }

    private fun http(
        url: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
        timeoutMs: Int = 12000
    ): Pair<Int, String> {
        val c = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 8000
            readTimeout = timeoutMs
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) NalivyCore/2.0")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Accept-Encoding", "identity")
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
        }
        try {
            if (body != null) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = c.responseCode
            val stream = if (code in 200..299) c.inputStream else c.errorStream
            val text = stream?.use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > 8 * 1024 * 1024) break
                    out.write(buf, 0, n)
                }
                out.toString("UTF-8")
            }.orEmpty()
            return code to text
        } finally {
            c.disconnect()
        }
    }

    /** Parses a Spotify Web Player /api/token answer. Null when malformed or anonymous. */
    fun parseWebToken(payload: String?, now: Long = System.currentTimeMillis()): WebToken? {
        if (payload.isNullOrBlank()) return null
        val obj = runCatching { json.parseToJsonElement(payload) as? JsonObject }.getOrNull() ?: return null
        if (obj.bool("isAnonymous")) return null
        val access = obj.str("accessToken").ifBlank { obj.str("access_token") }
        if (access.isBlank()) return null
        val until = (obj["accessTokenExpirationTimestampMs"] as? JsonPrimitive)?.contentOrNull?.toLongOrNull()
            ?: (now + 30 * 60_000L)
        return WebToken(access, until, obj.str("clientId").ifBlank { null })
    }

    /** Parses any Spotify token answer, anonymous included (public embed page token). */
    fun parsePublicToken(payload: String?, now: Long = System.currentTimeMillis()): WebToken? {
        if (payload.isNullOrBlank()) return null
        val obj = runCatching { json.parseToJsonElement(payload) as? JsonObject }.getOrNull() ?: return null
        val access = obj.str("accessToken").ifBlank { obj.str("access_token") }
        if (access.isBlank()) return null
        val until = (obj["accessTokenExpirationTimestampMs"] as? JsonPrimitive)?.contentOrNull?.toLongOrNull()
            ?: (now + 30 * 60_000L)
        return WebToken(access, until, obj.str("clientId").ifBlank { null })
    }

    /** Reads the public access token from a Spotify embed page (__NEXT_DATA__ session). */
    fun publicTokenFromPage(html: String?, now: Long = System.currentTimeMillis()): WebToken? {
        if (html.isNullOrBlank()) return null
        val match = Regex("""<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)</script>""").find(html) ?: return null
        val root = runCatching { json.parseToJsonElement(match.groupValues[1]) as? JsonObject }.getOrNull() ?: return null
        val session = root.obj("props")?.obj("pageProps")?.obj("state")?.obj("settings")?.obj("session") ?: return null
        return parsePublicToken(session.toString(), now)
    }

    @Synchronized
    private fun invalidatePublicToken() {
        publicValue = null
        publicUntil = 0L
    }

    private suspend fun publicToken(): String? {
        val now = System.currentTimeMillis()
        publicValue?.let { if (now < publicUntil - 60_000L) return it }
        if (now < publicFailedUntil) return null
        return publicLock.withLock {
            val t = System.currentTimeMillis()
            publicValue?.let { if (t < publicUntil - 60_000L) return@withLock it }
            if (t < publicFailedUntil) return@withLock null
            val (code, html) = withContext(Dispatchers.IO) {
                runCatching {
                    http(PUBLIC_EMBED_URL, headers = mapOf("User-Agent" to PUBLIC_BROWSER_UA, "Accept" to "text/html"))
                }.getOrElse { 0 to "" }
            }
            val parsed = if (code in 200..299) publicTokenFromPage(html, t) else null
            if (parsed != null && parsed.until > t + 30_000L) {
                publicValue = parsed.access
                publicUntil = parsed.until
                publicFailedUntil = 0L
                parsed.access
            } else {
                publicFailedUntil = t + 30_000L
                null
            }
        }
    }

    /** Stores a token answer harvested from the Web Player page and persists it. */
    @Synchronized
    fun acceptToken(payload: String?): Boolean {
        val parsed = parseWebToken(payload) ?: return false
        token = parsed.access
        tokenUntil = parsed.until
        parsed.clientId?.let { tokenClientId = it }
        failedUntil = 0L
        loadedStored = true
        saveToken(payload)
        return true
    }

    private fun loadStored(now: Long) {
        if (loadedStored) return
        loadedStored = true
        val parsed = parseWebToken(storedToken(), now) ?: return
        if (parsed.until > now + 60_000L) {
            token = parsed.access
            tokenUntil = parsed.until
            parsed.clientId?.let { tokenClientId = it }
        }
    }

    private suspend fun userToken(): String? {
        val now = System.currentTimeMillis()
        token?.let { if (now < tokenUntil - 60_000L) return it }
        loadStored(now)
        token?.let { if (now < tokenUntil - 60_000L) return it }
        if (now < failedUntil) return null
        return mintLock.withLock {
            val t = System.currentTimeMillis()
            token?.let { if (t < tokenUntil - 60_000L) return@withLock it }
            if (t < failedUntil || !loggedIn()) return@withLock null
            val payload = runCatching { mint() }.getOrNull()
            if (acceptToken(payload)) token
            else {
                // A failed token mint is not retried on every call: 20 s of rest.
                failedUntil = t + 20_000L
                null
            }
        }
    }

    /** A valid cached user token, without opening the token WebView. */
    private fun cachedUserToken(): String? {
        val now = System.currentTimeMillis()
        token?.let { if (now < tokenUntil - 60_000L) return it }
        loadStored(now)
        return token?.takeIf { now < tokenUntil - 60_000L }
    }

    fun hasUserToken(): Boolean = cachedUserToken() != null

    @Volatile private var appVersion: String? = null
    @Volatile private var clientTokenValue: String? = null
    @Volatile private var clientTokenUntil = 0L
    private val clientTokenLock = Mutex()
    private val appVersionLock = Mutex()

    /** Current Web Player app version from open.spotify.com (appServerConfig, base64 JSON). */
    private suspend fun appVersion(): String {
        appVersion?.let { return it }
        return appVersionLock.withLock {
            appVersion?.let { return@withLock it }
            val (code, html) = withContext(Dispatchers.IO) {
                runCatching { http("https://open.spotify.com/", headers = mapOf("Accept" to "text/html")) }.getOrElse { 0 to "" }
            }
            val b64 = if (code in 200..299) Regex("""<script id="appServerConfig" type="text/plain">([^<]+)</script>""").find(html)?.groupValues?.getOrNull(1) else null
            val parsed = runCatching {
                val raw = java.util.Base64.getDecoder().decode(b64!!.trim()).toString(Charsets.UTF_8)
                (json.parseToJsonElement(raw) as? JsonObject)?.str("clientVersion").orEmpty()
            }.getOrNull()
            val v = parsed?.takeIf { it.isNotBlank() } ?: FALLBACK_APP_VERSION
            appVersion = v
            v
        }
    }

    /** Client token from clienttoken.spotify.com; null when not available (reads still work). */
    private suspend fun clientToken(): String? {
        val now = System.currentTimeMillis()
        clientTokenValue?.let { if (now < clientTokenUntil - 60_000L) return it }
        return clientTokenLock.withLock {
            val t = System.currentTimeMillis()
            clientTokenValue?.let { if (t < clientTokenUntil - 60_000L) return@withLock it }
            val version = runCatching { appVersion() }.getOrNull() ?: FALLBACK_APP_VERSION
            val cid = tokenClientId ?: WEB_PLAYER_CLIENT_ID
            val body = buildJsonObject {
                put("client_data", buildJsonObject {
                    put("client_version", version)
                    put("client_id", cid)
                    put("js_sdk_data", buildJsonObject {
                        put("device_brand", "unknown")
                        put("device_model", "unknown")
                        put("os", "android")
                        put("os_version", "14")
                        put("device_id", java.util.UUID.nameUUIDFromBytes(cid.toByteArray()).toString())
                        put("device_type", "smartphone")
                    })
                })
            }
            val (code, text) = withContext(Dispatchers.IO) {
                runCatching {
                    http(
                        "https://clienttoken.spotify.com/v1/clienttoken", "POST",
                        mapOf("Origin" to "https://open.spotify.com", "Referer" to "https://open.spotify.com/", "Accept" to "application/json"),
                        body.toString(), 12000
                    )
                }.getOrElse { 0 to "" }
            }
            val granted = if (code in 200..299) runCatching {
                (json.parseToJsonElement(text) as? JsonObject)?.obj("granted_token")
            }.getOrNull() else null
            val value = granted?.str("token")?.takeIf { it.isNotBlank() }
            if (value != null) {
                val seconds = granted.long("expires_after_seconds").takeIf { it > 0 } ?: 3600L
                clientTokenValue = value
                clientTokenUntil = t + seconds.coerceIn(60L, 86_400L) * 1000L
            }
            value
        }
    }

    @Volatile private var tokenClientId: String? = null

    private suspend fun callGql(
        operation: String,
        hash: String,
        variables: JsonObject,
        bearer: String,
        clientToken: String?
    ): Pair<Int, JsonObject?> {
        val body = buildJsonObject {
            put("operationName", operation)
            put("variables", variables)
            put("extensions", buildJsonObject {
                put("persistedQuery", buildJsonObject {
                    put("version", 1)
                    put("sha256Hash", hash)
                })
            })
        }.toString()
        val headers = linkedMapOf(
            "Authorization" to "Bearer $bearer",
            "Origin" to "https://open.spotify.com",
            "Referer" to "https://open.spotify.com/",
            "App-Platform" to "WebPlayer",
            "Accept-Language" to "en-US,en;q=0.9"
        )
        clientToken?.takeIf { it.isNotBlank() }?.let { headers["Client-Token"] = it }
        appVersion?.takeIf { it.isNotBlank() }?.let { headers["Spotify-App-Version"] = it }
        val (code, text) = withContext(Dispatchers.IO) {
            runCatching { http(GRAPHQL_URL, "POST", headers, body, 15000) }.getOrElse { 0 to "" }
        }
        if (code !in 200..299) return code to null
        val obj = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()
        if (obj == null || obj["errors"] != null) return code to null
        return code to obj
    }

    /** Partner GraphQL call. Public embed token first; cached user token as fallback. */
    private suspend fun gql(operation: String, hash: String, variables: JsonObject): JsonObject? {
        val ct = runCatching { clientToken() }.getOrNull()
        val publicBearer = publicToken()
        if (publicBearer != null) {
            val (code, obj) = callGql(operation, hash, variables, publicBearer, ct)
            if (obj != null) return obj
            if (code == 401 || code == 403) {
                invalidatePublicToken()
                publicToken()?.let { t ->
                    val (_, retry) = callGql(operation, hash, variables, t, ct)
                    if (retry != null) return retry
                }
            }
        }
        cachedUserToken()?.let { t ->
            val (_, obj) = callGql(operation, hash, variables, t, ct)
            if (obj != null) return obj
        }
        return null
    }

    /** GraphQL call that needs a signed-in user. allowMint=false never opens the mint WebView. */
    private suspend fun gqlUser(
        operation: String,
        hash: String,
        variables: JsonObject,
        allowMint: Boolean = true
    ): JsonObject? {
        if (!loggedIn()) return null
        val bearer = (if (allowMint) userToken() else cachedUserToken()) ?: return null
        val ct = runCatching { clientToken() }.getOrNull()
        val (_, obj) = callGql(operation, hash, variables, bearer, ct)
        return obj
    }

    private fun JsonObject.objPath(vararg keys: String): JsonObject? {
        var cur: JsonObject? = this
        for (k in keys) cur = cur?.obj(k) ?: return null
        return cur
    }

    private fun homeShelvesFrom(root: JsonObject): List<Shelf> {
        val sections = root.objPath("data", "home", "sectionContainer", "sections")?.arr("items").orEmpty()
        val shelves = ArrayList<Shelf>()
        for ((index, el) in sections.withIndex()) {
            val sec = el as? JsonObject ?: continue
            val titleObj = sec.obj("data")?.obj("title")
            val title = titleObj?.let { it.str("transformedLabel").ifBlank { it.str("text") } }.orEmpty().trim().ifBlank { "Spotify" }
            val tracks = ArrayList<Track>()
            val others = ArrayList<EchoMediaItem>()
            for (it in sec.obj("sectionItems")?.arr("items").orEmpty()) {
                val content = (it as? JsonObject)?.obj("content") ?: continue
                val data = content.obj("data") ?: continue
                when (data.str("__typename")) {
                    "Track" -> SpotifyMapper.gqlTrack(data)?.let { t -> if (!CoreFilters.isUnreachablePodcast(t)) tracks.add(t) }
                    "Artist" -> SpotifyMapper.gqlArtist(data)?.let { if (!CoreFilters.isUnreachablePodcast(it)) others.add(it) }
                    "Album" -> SpotifyMapper.gqlAlbum(data)?.let { if (!CoreFilters.isUnreachablePodcast(it)) others.add(it) }
                    "Playlist" -> SpotifyMapper.gqlPlaylist(data)?.let { if (!CoreFilters.isUnreachablePodcast(it)) others.add(it) }
                }
            }
            val id = "spotify_home_$index"
            if (tracks.isNotEmpty()) shelves.add(Shelf.Lists.Tracks(id, title, tracks))
            else if (others.isNotEmpty()) shelves.add(Shelf.Lists.Items(id, title, others))
        }
        return shelves
    }

    suspend fun searchShelves(query: String): List<Shelf> = coroutineScope {
        val common = buildJsonObject {
            put("searchTerm", query)
            put("offset", 0)
            put("limit", 10)
            put("numberOfTopResults", 10)
            put("includeAudiobooks", true)
            put("includeAuthors", true)
            put("includePreReleases", false)
            put("includeAlbumPreReleases", false)
            put("includeEpisodeContentRatingsV2", true)
        }
        val tracksD = async { gql("searchTracks", HASH_SEARCH_TRACKS, common) }
        val artistsD = async { gql("searchArtists", HASH_SEARCH_ARTISTS, common) }
        val albumsD = async { gql("searchAlbums", HASH_SEARCH_ALBUMS, common) }
        val playlistsD = async { gql("searchPlaylists", HASH_SEARCH_PLAYLISTS, common) }
        val shelves = ArrayList<Shelf>()
        val tracks = tracksD.await()?.objPath("data", "searchV2", "tracksV2")?.arr("items").orEmpty()
            .mapNotNull { el ->
                val row = el as? JsonObject ?: return@mapNotNull null
                val data = row.obj("item")?.obj("data") ?: return@mapNotNull null
                SpotifyMapper.gqlTrack(data)
            }
        if (tracks.isNotEmpty()) {
            shelves.add(Shelf.Lists.Tracks("spotify_tracks", "Brani", tracks, type = Shelf.Lists.Type.Grid))
        }
        val artists = artistsD.await()?.objPath("data", "searchV2", "artists")?.arr("items").orEmpty()
            .mapNotNull { el ->
                val row = el as? JsonObject ?: return@mapNotNull null
                row.obj("data")?.let { SpotifyMapper.gqlArtist(it) }
            }
        if (artists.isNotEmpty()) shelves.add(Shelf.Lists.Items("spotify_artists", "Artisti", artists))
        val playlists = playlistsD.await()?.objPath("data", "searchV2", "playlists")?.arr("items").orEmpty()
            .mapNotNull { el ->
                val row = el as? JsonObject ?: return@mapNotNull null
                row.obj("data")?.let { SpotifyMapper.gqlPlaylist(it) }
            }
        if (playlists.isNotEmpty()) shelves.add(Shelf.Lists.Items("spotify_playlists", "Playlist", playlists))
        val albums = albumsD.await()?.objPath("data", "searchV2", "albumsV2")?.arr("items").orEmpty()
            .mapNotNull { el ->
                val row = el as? JsonObject ?: return@mapNotNull null
                row.obj("data")?.let { SpotifyMapper.gqlAlbum(it) }
            }
        if (albums.isNotEmpty()) shelves.add(Shelf.Lists.Items("spotify_albums", "Album", albums))
        CoreFilters.cleanShelves(shelves)
    }

    private suspend fun libraryPlaylists(allowMint: Boolean): List<Playlist> {
        if (!loggedIn()) return emptyList()
        if (!allowMint && !hasUserToken()) return emptyList()
        val vars = buildJsonObject {
            put("filters", JsonArray(listOf(JsonPrimitive("Playlists"))))
            put("order", JsonNull)
            put("textFilter", "")
            put("features", JsonArray(listOf("LIKED_SONGS", "YOUR_EPISODES_V2", "PRERELEASES", "EVENTS").map { JsonPrimitive(it) }))
            put("limit", 50)
            put("offset", 0)
            put("flatten", true)
            put("expandedFolders", JsonArray(emptyList()))
            put("folderUri", JsonNull)
            put("includeFoldersWhenFlattening", false)
        }
        val root = gqlUser("libraryV3", HASH_LIBRARY, vars, allowMint) ?: return emptyList()
        val items = root.objPath("data", "me", "libraryV3")?.arr("items").orEmpty()
        val own = if (allowMint) runCatching { myProfileUri() }.getOrNull() else null
        return items.mapNotNull { el ->
            val wrapper = el as? JsonObject ?: return@mapNotNull null
            val data = wrapper.obj("item")?.obj("data") ?: return@mapNotNull null
            if (data.str("__typename") != "Playlist") return@mapNotNull null
            val mapped = SpotifyMapper.gqlPlaylist(data) ?: return@mapNotNull null
            val ownerUri = data.obj("ownerV2")?.obj("data")?.str("uri").orEmpty()
            val editable = mapped.isEditable || (own != null && ownerUri == own)
            mapped.copy(isEditable = editable)
        }
    }

    private suspend fun userPlaylistsShelf(allowMint: Boolean = false): Shelf? {
        val items = libraryPlaylists(allowMint)
        return if (items.isEmpty()) null else Shelf.Lists.Items(
            "spotify_my_playlists", "Le tue playlist", items, type = Shelf.Lists.Type.Grid
        )
    }

    suspend fun homeShelves(): List<Shelf> {
        val shelves = ArrayList<Shelf>()
        val vars = buildJsonObject {
            put("timeZone", java.util.TimeZone.getDefault().id)
            put("sp_t", "")
            put("facet", "")
            put("sectionItemsLimit", 10)
            put("homeEndUserIntegration", "INTEGRATION_WEB_PLAYER")
            put("includeEpisodeContentRatingsV2", true)
            put("includeHomeChapterVideoCards", false)
        }
        // Personalized home after login: try the signed-in user token first (minting it when
        // needed), so the home feed and shelves reflect the account instead of the public one.
        val root = if (loggedIn()) {
            val bearer = runCatching { withTimeoutOrNull(15_000L) { userToken() } }.getOrNull()
            if (bearer != null) {
                val ct = runCatching { clientToken() }.getOrNull()
                callGql("home", HASH_HOME, vars, bearer, ct).second
            } else null
        } else null
        val resolved = root ?: gql("home", HASH_HOME, vars)
        if (resolved != null) shelves.addAll(homeShelvesFrom(resolved))
        // Own playlists: mint when logged in so they show up after login.
        userPlaylistsShelf(allowMint = loggedIn())?.let { shelves.add(0, it) }
        return CoreFilters.cleanShelves(shelves)
    }

    suspend fun libraryShelves(): List<Shelf> = CoreFilters.cleanShelves(listOfNotNull(userPlaylistsShelf(allowMint = true)))

    suspend fun loadPlaylist(id: String): Playlist? {
        val pid = SpotifyMapper.bare(id)
        if (pid.isBlank()) return null
        val vars = buildJsonObject {
            put("uri", "spotify:playlist:$pid")
            put("offset", 0)
            put("limit", 1)
            put("enableWatchFeedEntrypoint", false)
            put("includeEpisodeContentRatingsV2", true)
        }
        val root = gql("fetchPlaylist", HASH_PLAYLIST, vars) ?: return null
        val playlist = root.obj("data")?.obj("playlistV2") ?: return null
        return SpotifyMapper.gqlPlaylist(playlist)
    }

    fun playlistTracks(id: String): PagedData<Track> {
        val pid = SpotifyMapper.bare(id)
        return PagedData.Continuous { cont ->
            if (pid.isBlank()) return@Continuous Page(emptyList(), null)
            val offset = cont?.toIntOrNull() ?: 0
            val vars = buildJsonObject {
                put("uri", "spotify:playlist:$pid")
                put("offset", offset)
                put("limit", 50)
                put("includeEpisodeContentRatingsV2", true)
            }
            val root = gql("fetchPlaylistContents", HASH_PLAYLIST, vars)
                ?: return@Continuous Page(emptyList(), null)
            val content = root.obj("data")?.obj("playlistV2")?.obj("content")
                ?: return@Continuous Page(emptyList(), null)
            val tracks = content.arr("items").orEmpty().mapNotNull { el ->
                val item = el as? JsonObject ?: return@mapNotNull null
                val t = item.obj("itemV2")?.obj("data") ?: return@mapNotNull null
                val mapped = SpotifyMapper.gqlTrack(t) ?: return@mapNotNull null
                if (CoreFilters.isUnreachablePodcast(mapped)) null else mapped
            }
            val total = content.long("totalCount")
            val paging = content.obj("pagingInfo")
            val next = if (paging != null) (paging.long("offset") + paging.long("limit")).toInt() else offset + 50
            Page(tracks, if (tracks.isNotEmpty() && next.toLong() < total) next.toString() else null)
        }
    }

    suspend fun loadTrack(id: String): Track? {
        val tid = SpotifyMapper.bare(id)
        if (tid.isBlank()) return null
        val root = gql(
            "getTrack", HASH_TRACK,
            buildJsonObject {
                put("uri", "spotify:track:$tid")
                put("includeVideoAssociationItems", false)
            }
        ) ?: return null
        val track = root.obj("data")?.obj("trackUnion") ?: return null
        return SpotifyMapper.gqlTrack(track)
    }

    suspend fun loadAlbum(id: String): Album? {
        val aid = SpotifyMapper.bare(id)
        if (aid.isBlank()) return null
        val root = gql(
            "getAlbum", HASH_ALBUM,
            buildJsonObject {
                put("uri", "spotify:album:$aid")
                put("locale", "")
                put("offset", 0)
                put("limit", 1)
            }
        ) ?: return null
        return root.obj("data")?.obj("albumUnion")?.let { SpotifyMapper.gqlAlbum(it) }
    }

    fun albumTracks(id: String): PagedData<Track> {
        val aid = SpotifyMapper.bare(id)
        var album: Album? = null
        return PagedData.Continuous { cont ->
            if (aid.isBlank()) return@Continuous Page(emptyList(), null)
            val offset = cont?.toIntOrNull() ?: 0
            val root = gql(
                "queryAlbumTracks", HASH_ALBUM,
                buildJsonObject {
                    put("uri", "spotify:album:$aid")
                    put("offset", offset)
                    put("limit", 50)
                }
            ) ?: return@Continuous Page(emptyList(), null)
            val union = root.obj("data")?.obj("albumUnion") ?: return@Continuous Page(emptyList(), null)
            if (album == null) album = SpotifyMapper.gqlAlbum(union)
            val tracksV2 = union.obj("tracksV2")
            val tracks = tracksV2?.arr("items").orEmpty().mapNotNull { el ->
                (el as? JsonObject)?.obj("track")?.let { t -> SpotifyMapper.gqlTrack(t, album) }
            }
            val total = tracksV2?.long("totalCount") ?: 0L
            val next = offset + tracks.size
            Page(tracks, if (tracks.isNotEmpty() && next.toLong() < total) next.toString() else null)
        }
    }

    suspend fun loadArtist(id: String): Artist? {
        val aid = SpotifyMapper.bare(id)
        if (aid.isBlank()) return null
        val root = gql(
            "queryArtistOverview", HASH_ARTIST,
            buildJsonObject {
                put("uri", "spotify:artist:$aid")
                put("locale", "")
                put("preReleaseV2", false)
            }
        ) ?: return null
        val artist = root.obj("data")?.obj("artistUnion") ?: return null
        return SpotifyMapper.gqlArtist(artist)
    }

    suspend fun artistShelves(id: String): List<Shelf> {
        val aid = SpotifyMapper.bare(id)
        if (aid.isBlank()) return emptyList()
        val root = gql(
            "queryArtistOverview", HASH_ARTIST,
            buildJsonObject {
                put("uri", "spotify:artist:$aid")
                put("locale", "")
                put("preReleaseV2", false)
            }
        ) ?: return emptyList()
        val artist = root.obj("data")?.obj("artistUnion") ?: return emptyList()
        val discography = artist.obj("discography")
        val shelves = ArrayList<Shelf>()
        val top = discography?.obj("topTracks")?.arr("items").orEmpty().mapNotNull { el ->
            val row = el as? JsonObject ?: return@mapNotNull null
            row.obj("track")?.let { SpotifyMapper.gqlTrack(it) }
        }
        if (top.isNotEmpty()) shelves.add(Shelf.Lists.Tracks("spotify_artist_top", "Brani popolari", top))
        val albums = discography?.obj("popularReleasesAlbums")?.arr("items").orEmpty().mapNotNull { el ->
            (el as? JsonObject)?.let { SpotifyMapper.gqlAlbum(it) }
        }
        if (albums.isNotEmpty()) shelves.add(Shelf.Lists.Items("spotify_artist_albums", "Album", albums))
        return CoreFilters.cleanShelves(shelves)
    }

    // ── Playlist edits (signed-in user, same operations as the Nalivy app) ─────────

    private fun myProfileUri(root: JsonObject): String? =
        root.objPath("data", "me", "profile")?.str("uri")
            ?.takeIf { it.startsWith("spotify:user:") && it.length > 13 }

    private suspend fun myProfileUri(): String =
        myProfileUri(gqlUser("profileAttributes", HASH_PROFILE, JsonObject(emptyMap())) ?: JsonObject(emptyMap()))
            ?: error("Spotify: profilo non disponibile")

    private fun trackUri(track: Track): String? {
        val raw = track.extras["uri"] ?: track.id
        return raw.takeIf { it.startsWith("spotify:track:") }
    }

    private suspend fun gqlMutate(operation: String, variables: JsonObject) {
        val bearer = userToken() ?: error("Spotify: accedi per modificare le playlist")
        val ct = runCatching { clientToken() }.getOrNull()
        val (code, obj) = callGql(operation, HASH_MUTATE, variables, bearer, ct)
        if (code !in 200..299 || obj == null) error("Spotify: modifica playlist rifiutata (HTTP $code)")
    }

    private suspend fun spclient(path: String, body: JsonObject): JsonObject {
        val bearer = userToken() ?: error("Spotify: accedi per modificare le playlist")
        val ct = runCatching { clientToken() }.getOrNull()
        val headers = linkedMapOf(
            "Authorization" to "Bearer $bearer",
            "App-Platform" to "WebPlayer",
            "Origin" to "https://open.spotify.com",
            "Referer" to "https://open.spotify.com/",
            "Accept" to "application/json"
        )
        ct?.takeIf { it.isNotBlank() }?.let { headers["Client-Token"] = it }
        val (code, text) = withContext(Dispatchers.IO) {
            runCatching { http("https://spclient.wg.spotify.com/$path", "POST", headers, body.toString(), 15000) }
                .getOrElse { 0 to "" }
        }
        if (code !in 200..299) error("Spotify: richiesta playlist fallita (HTTP $code)")
        return runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: JsonObject(emptyMap())
    }

    private fun updateListAttributes(title: String, description: String): JsonObject = buildJsonObject {
        put("kind", 6)
        put("updateListAttributes", buildJsonObject {
            put("newAttributes", buildJsonObject {
                put("values", buildJsonObject {
                    put("name", title)
                    put("description", description)
                    put("formatAttributes", JsonArray(emptyList()))
                    put("pictureSize", JsonArray(emptyList()))
                })
                put("noValue", JsonArray(emptyList()))
            })
        })
    }

    private fun deltaBody(ops: List<JsonObject>): JsonObject = buildJsonObject {
        put("deltas", JsonArray(listOf(buildJsonObject {
            put("ops", JsonArray(ops))
            put("info", buildJsonObject { put("source", buildJsonObject { put("client", 5) }) })
        })))
    }

    private suspend fun rootlistChanges(id: String, add: Boolean, uri: String) {
        val user = myProfileUri().removePrefix("spotify:user:")
        val item = buildJsonObject {
            put("uri", uri)
            if (add) put("attributes", buildJsonObject {
                put("timestamp", System.currentTimeMillis())
                put("formatAttributes", JsonArray(emptyList()))
                put("availableSignals", JsonArray(emptyList()))
            })
        }
        val op = buildJsonObject {
            put("kind", if (add) 2 else 3)
            put(if (add) "add" else "rem", buildJsonObject {
                put("items", JsonArray(listOf(item)))
                put(if (add) "addFirst" else "itemsAsKey", true)
            })
        }
        spclient("playlist/v2/user/$user/rootlist/changes", deltaBody(listOf(op)))
    }

    /** Current playlist rows as (uid, track uri), capped at 5000 rows. */
    private suspend fun playlistRows(pid: String): List<Pair<String, String>> {
        val bearer = userToken() ?: error("Spotify: accedi per modificare le playlist")
        val ct = runCatching { clientToken() }.getOrNull()
        val out = ArrayList<Pair<String, String>>()
        var offset = 0
        while (offset < 5000) {
            val vars = buildJsonObject {
                put("uri", "spotify:playlist:$pid")
                put("offset", offset)
                put("limit", 100)
                put("includeEpisodeContentRatingsV2", true)
            }
            val (_, root) = callGql("fetchPlaylistContents", HASH_PLAYLIST, vars, bearer, ct)
            val content = root?.obj("data")?.obj("playlistV2")?.obj("content") ?: break
            val rows = content.arr("items").orEmpty()
            for (el in rows) {
                val row = el as? JsonObject ?: continue
                val uid = row.str("uid")
                if (uid.isBlank()) continue
                val uri = row.obj("itemV2")?.obj("data")?.str("uri").orEmpty()
                out.add(uid to uri)
            }
            val total = content.long("totalCount")
            offset += rows.size
            if (rows.isEmpty() || offset.toLong() >= total) break
        }
        return out
    }

    suspend fun listEditablePlaylists(track: Track?): List<Pair<Playlist, Boolean>> {
        if (!loggedIn()) return emptyList()
        // Only owned/collaborative playlists (isEditable comes from capabilities or owner match).
        return libraryPlaylists(allowMint = true).filter { it.isEditable }.map { it to false }
    }

    suspend fun createPlaylist(title: String, description: String?): Playlist {
        val desc = description.orEmpty()
        val created = spclient("playlist/v2/playlist", buildJsonObject {
            put("ops", JsonArray(listOf(updateListAttributes(title, desc))))
        })
        val uri = created.str("uri")
        if (!uri.startsWith("spotify:playlist:")) error("Spotify: creazione playlist non confermata")
        val id = uri.substringAfterLast(':')
        rootlistChanges(id, add = true, uri = uri)
        return Playlist(
            id = "spotify:playlist:$id",
            title = title,
            isEditable = true,
            isPrivate = true,
            description = desc.ifBlank { null },
            extras = mapOf("uri" to "spotify:playlist:$id", "type" to "playlist")
        )
    }

    suspend fun editPlaylistMetadata(playlist: Playlist, title: String, description: String?) {
        val pid = SpotifyMapper.bare(playlist.id)
        if (pid.isBlank()) return
        spclient("playlist/v2/playlist/$pid/changes", deltaBody(listOf(updateListAttributes(title, description.orEmpty()))))
    }

    suspend fun deletePlaylist(playlist: Playlist) {
        val pid = SpotifyMapper.bare(playlist.id)
        if (pid.isBlank()) return
        rootlistChanges(pid, add = false, uri = "spotify:playlist:$pid")
    }

    suspend fun addTracksToPlaylist(playlist: Playlist, index: Int, new: List<Track>) {
        val pid = SpotifyMapper.bare(playlist.id)
        if (pid.isBlank() || new.isEmpty()) return
        val uris = new.mapNotNull { trackUri(it) }
        if (uris.isEmpty()) return
        val rows = playlistRows(pid)
        val target = rows.getOrNull(index)?.first
        val position = buildJsonObject {
            put("moveType", if (target != null) "BEFORE_UID" else "BOTTOM_OF_PLAYLIST")
            put("fromUid", target?.let { JsonPrimitive(it) } ?: JsonNull)
        }
        val vars = buildJsonObject {
            put("playlistUri", "spotify:playlist:$pid")
            put("playlistItemUris", JsonArray(uris.map { JsonPrimitive(it) }))
            put("newPosition", position)
        }
        gqlMutate("addToPlaylist", vars)
    }

    suspend fun removeTracksFromPlaylist(playlist: Playlist, tracks: List<Track>, indexes: List<Int>) {
        val pid = SpotifyMapper.bare(playlist.id)
        if (pid.isBlank()) return
        val rows = playlistRows(pid)
        val uids = LinkedHashSet<String>()
        for (i in indexes) rows.getOrNull(i)?.first?.let { uids.add(it) }
        if (uids.isEmpty()) {
            val want = tracks.mapNotNull { trackUri(it) }.toSet()
            rows.filter { it.second in want }.forEach { uids.add(it.first) }
        }
        if (uids.isEmpty()) return
        val vars = buildJsonObject {
            put("playlistUri", "spotify:playlist:$pid")
            put("uids", JsonArray(uids.map { JsonPrimitive(it) }))
        }
        gqlMutate("removeFromPlaylist", vars)
    }

    suspend fun moveTrackInPlaylist(playlist: Playlist, fromIndex: Int, toIndex: Int) {
        val pid = SpotifyMapper.bare(playlist.id)
        if (pid.isBlank()) return
        val rows = playlistRows(pid)
        val source = rows.getOrNull(fromIndex)?.first ?: return
        val remaining = rows.filterIndexed { i, _ -> i != fromIndex }
        val to = toIndex.coerceIn(0, remaining.size)
        val target = remaining.getOrNull(to)?.first
        val position = buildJsonObject {
            put("moveType", if (target != null) "BEFORE_UID" else "BOTTOM_OF_PLAYLIST")
            put("fromUid", target?.let { JsonPrimitive(it) } ?: JsonNull)
        }
        val vars = buildJsonObject {
            put("playlistUri", "spotify:playlist:$pid")
            put("uids", JsonArray(listOf(JsonPrimitive(source))))
            put("newPosition", position)
        }
        gqlMutate("moveItemsInPlaylist", vars)
    }
}
/**
 * Echo WebView request that mints a Spotify Web Player token for the stored sp_dc session.
 * The sp_dc cookie goes in the first request header and in the cookie store (page-start JS),
 * so the page loads logged in. The page hook keeps the /api/token answer and the stop JS
 * returns it. An anonymous answer is ignored.
 */
internal class SpotifyTokenRequest(
    spDc: String,
    cookieHeader: String = "sp_dc=$spDc"
) : WebViewRequest.Evaluate<String> {
    override val initialUrl = NetworkRequest(
        "https://open.spotify.com/",
        mapOf(
            "Cookie" to cookieHeader.ifBlank { "sp_dc=$spDc" },
            "User-Agent" to USER_AGENT,
            "Accept-Language" to "it-IT,it;q=0.9,en;q=0.8"
        )
    )
    // The page's own authenticated API request is the stop point: by then the token
    // exists and is captured from the Authorization header (or the /api/token answer).
    // The read JS is synchronous: a detached hidden WebView still answers it (no timers).
    override val stopUrlRegex = Regex(
        """^https://(?:api-partner\.spotify\.com|api\.spotify\.com|spclient\.wikimedia\.org|gae2\.spotify\.com|gew1-spclient\.spotify\.com)/.*$"""
    )
    override val maxTimeout = 25_000L
    override val dontCache = true
    override val javascriptToEvaluate = READ_JS
    override val javascriptToEvaluateOnPageStart = pageStartHook(spDc)
    override suspend fun onStop(url: NetworkRequest, data: String?): String? =
        data?.takeIf { it.contains("accessToken") }

    companion object {
        const val USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

        const val READ_JS =
            "function() { try { if (window.__ncToken) return window.__ncToken; " +
                "if (window.__ncBearer) return JSON.stringify({ accessToken: window.__ncBearer, " +
                "accessTokenExpirationTimestampMs: Date.now() + 1800000, isAnonymous: false }); } " +
                "catch (e) {} return null; }"

        internal fun pageStartHook(spDc: String): String {
            val cookie = "sp_dc=" + spDc + "; path=/; secure"
            return """function() {
  try {
    var setCookie = function () { try { document.cookie = ${jsString(cookie)}; } catch (e) {} };
    setCookie();
    setTimeout(setCookie, 50);
    setTimeout(setCookie, 200);
  } catch (e) {}
  if (window.__ncTokenHooked) return;
  window.__ncTokenHooked = true;
  var saveBearer = function (headers) {
    try {
      var value = null;
      if (!headers) return;
      if (typeof headers.get === 'function') value = headers.get('authorization');
      else if (Object.prototype.toString.call(headers) === '[object Array]') {
        for (var i = 0; i < headers.length; i++) {
          if (headers[i] && String(headers[i][0]).toLowerCase() === 'authorization') value = headers[i][1];
        }
      } else {
        for (var k in headers) {
          if (Object.prototype.hasOwnProperty.call(headers, k) && String(k).toLowerCase() === 'authorization') value = headers[k];
        }
      }
      if (value && /^Bearer\s+/i.test(String(value))) window.__ncBearer = String(value).replace(/^Bearer\s+/i, '');
    } catch (e) {}
  };
  var wanted = function (url) { return String(url).indexOf('/api/token') !== -1; };
  var save = function (body) {
    try {
      var data = JSON.parse(body);
      if (data && data.accessToken && !data.isAnonymous) window.__ncToken = body;
    } catch (e) {}
  };
  var originalFetch = window.fetch;
  if (originalFetch) window.fetch = function (input, init) {
    try {
      if (init && init.headers) saveBearer(init.headers);
      if (input && input.headers) saveBearer(input.headers);
    } catch (e) {}
    var url = input && input.url ? input.url : input;
    var response = originalFetch.apply(this, arguments);
    if (wanted(url)) response.then(function (r) {
      r.clone().text().then(save).catch(function () {});
    }).catch(function () {});
    return response;
  };
  var originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__ncTokenUrl = url;
    return originalOpen.apply(this, arguments);
  };
  var originalSet = XMLHttpRequest.prototype.setRequestHeader;
  if (originalSet) XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      if (String(name).toLowerCase() === 'authorization' && /^Bearer\s+/i.test(String(value))) {
        window.__ncBearer = String(value).replace(/^Bearer\s+/i, '');
      }
    } catch (e) {}
    return originalSet.apply(this, arguments);
  };
  var originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    var xhr = this;
    xhr.addEventListener('load', function () {
      if (wanted(xhr.__ncTokenUrl)) save(xhr.responseText);
    });
    return originalSend.apply(this, arguments);
  };
}""".trimIndent()
        }

        private fun jsString(raw: String): String =
            "\"" + raw.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ").replace("\r", " ") + "\""
    }
}

