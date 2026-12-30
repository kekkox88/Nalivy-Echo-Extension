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
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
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
private const val HASH_TRACK = "ae85b52abb74d20a4c331d4143d4772c95f34757bfa8c625474b912b9055b5c0"
private const val HASH_ALBUM = "8f4cd5650f9d80349dbe68684057476d8bf27a5c51687b2b1686099ab5631589"
private const val HASH_PLAYLIST = "19ff1327c29e99c208c86d7a9d8f1929cfdf3d3202a0ff4253c821f1901aa94d"
private const val HASH_ARTIST = "4bc52527bb77a5f8bbb9afe491e9aa725698d29ab73bff58d49169ee29800167"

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
            type = albumType(obj.str("type")),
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
            type = albumType(obj.str("type")),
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
        val cover = gqlImage(obj.arr("images")?.firstOrNull() as? JsonObject)
        val desc = obj.str("description").replace(Regex("<[^>]*>"), "").trim().ifBlank { null }
        return Playlist(
            id = "spotify:playlist:$id",
            title = title,
            isEditable = false,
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

    private suspend fun callApi(path: String, method: String, body: String?, bearer: String): Pair<Int, JsonElement?> {
        val (code, text) = withContext(Dispatchers.IO) {
            runCatching {
                http("https://api.spotify.com/v1$path", method, mapOf("Authorization" to "Bearer $bearer"), body)
            }.getOrElse { 0 to "" }
        }
        if (code !in 200..299) return code to null
        if (text.isBlank()) return code to JsonNull
        return code to runCatching { json.parseToJsonElement(text) }.getOrNull()
    }

    /** A valid cached user token, without opening the token WebView. */
    private fun cachedUserToken(): String? {
        val now = System.currentTimeMillis()
        token?.let { if (now < tokenUntil - 60_000L) return it }
        loadStored(now)
        return token?.takeIf { now < tokenUntil - 60_000L }
    }

    fun hasUserToken(): Boolean = cachedUserToken() != null

    /**
     * Spotify Web API call for public data: the anonymous embed token is always tried
     * first, so no call waits for the hidden WebView token mint. A user token already in
     * memory or in the settings is only a fallback. userOnly calls (your playlists) need
     * the login token and may mint it.
     */
    private suspend fun api(path: String, method: String = "GET", body: String? = null, userOnly: Boolean = false): JsonElement? {
        if (userOnly) return userToken()?.let { t -> callApi(path, method, body, t).second }
        val publicBearer = publicToken()
        if (publicBearer != null) {
            val (code, data) = callApi(path, method, body, publicBearer)
            if (code in 200..299 && data != null) return data
            if (code == 401 || code == 403) {
                invalidatePublicToken()
                publicToken()?.let { t ->
                    val (c2, d2) = callApi(path, method, body, t)
                    if (c2 in 200..299 && d2 != null) return d2
                }
            }
        }
        return cachedUserToken()?.let { t -> callApi(path, method, body, t).second }
    }

    /** Partner GraphQL call. Public embed token first; cached user token as fallback. */
    private suspend fun gql(operation: String, hash: String, variables: JsonObject): JsonObject? {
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
        suspend fun once(bearer: String): Pair<Int, JsonObject?> {
            val (code, text) = withContext(Dispatchers.IO) {
                runCatching {
                    http(
                        GRAPHQL_URL, "POST",
                        mapOf(
                            "Authorization" to "Bearer $bearer",
                            "Origin" to "https://open.spotify.com",
                            "Referer" to "https://open.spotify.com/",
                            "App-Platform" to "WebPlayer",
                            "Accept-Language" to "en-US,en;q=0.9"
                        ),
                        body, 15000
                    )
                }.getOrElse { 0 to "" }
            }
            if (code !in 200..299) return code to null
            val obj = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()
            if (obj == null || obj["errors"] != null) return code to null
            return code to obj
        }
        val publicBearer = publicToken()
        if (publicBearer != null) {
            val (code, obj) = once(publicBearer)
            if (obj != null) return obj
            if (code == 401 || code == 403) {
                invalidatePublicToken()
                publicToken()?.let { t ->
                    val (_, retry) = once(t)
                    if (retry != null) return retry
                }
            }
        }
        cachedUserToken()?.let { t ->
            val (_, obj) = once(t)
            if (obj != null) return obj
        }
        return null
    }


    private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

    suspend fun searchShelves(query: String): List<Shelf> {
        val root = api("/search?q=${enc(query)}&type=track,playlist,album,artist&limit=10") as? JsonObject
            ?: return emptyList()
        val shelves = ArrayList<Shelf>()
        val tracks = root.obj("tracks")?.arr("items").orEmpty()
            .mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::track) }
        if (tracks.isNotEmpty()) {
            shelves.add(Shelf.Lists.Tracks("spotify_tracks", "Brani", tracks, type = Shelf.Lists.Type.Grid))
        }
        val artists = root.obj("artists")?.arr("items").orEmpty()
            .mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::artist) }
        if (artists.isNotEmpty()) shelves.add(Shelf.Lists.Items("spotify_artists", "Artisti", artists))
        val playlists = root.obj("playlists")?.arr("items").orEmpty()
            .mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::playlist) }
        if (playlists.isNotEmpty()) shelves.add(Shelf.Lists.Items("spotify_playlists", "Playlist", playlists))
        val albums = root.obj("albums")?.arr("items").orEmpty()
            .mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::album) }
        if (albums.isNotEmpty()) shelves.add(Shelf.Lists.Items("spotify_albums", "Album", albums))
        return CoreFilters.cleanShelves(shelves)
    }

    private suspend fun userPlaylistsShelf(allowMint: Boolean = false): Shelf? {
        if (!loggedIn()) return null
        if (!allowMint && !hasUserToken()) return null
        val root = api("/me/playlists?limit=20", userOnly = true) as? JsonObject ?: return null
        val items = root.arr("items").orEmpty().mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::playlist) }
        return if (items.isEmpty()) null else Shelf.Lists.Items(
            "spotify_my_playlists", "Le tue playlist", items, type = Shelf.Lists.Type.Grid
        )
    }

    suspend fun homeShelves(): List<Shelf> {
        val shelves = ArrayList<Shelf>()
        // Public shelves first: never wait for the token WebView on the Home feed.
        val fresh = (api("/browse/new-releases?limit=20") as? JsonObject)?.obj("albums")?.arr("items").orEmpty()
            .mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::album) }
        if (fresh.isNotEmpty()) {
            shelves.add(Shelf.Lists.Items("spotify_new_releases", "Nuove uscite", fresh))
        }
        userPlaylistsShelf(allowMint = false)?.let { shelves.add(0, it) }
        return CoreFilters.cleanShelves(shelves)
    }

    suspend fun libraryShelves(): List<Shelf> = CoreFilters.cleanShelves(listOfNotNull(userPlaylistsShelf(allowMint = true)))

    suspend fun loadPlaylist(id: String): Playlist? {
        val pid = SpotifyMapper.bare(id)
        if (pid.isBlank()) return null
        val root = gql(
            "fetchPlaylistWithGatedEntityRelations", HASH_PLAYLIST,
            buildJsonObject { put("uri", "spotify:playlist:$pid") }
        ) ?: return null
        val playlist = root.obj("data")?.obj("playlistV2") ?: return null
        return SpotifyMapper.gqlPlaylist(playlist)
    }

    fun playlistTracks(id: String): PagedData<Track> {
        val pid = SpotifyMapper.bare(id)
        return PagedData.Continuous { cont ->
            if (pid.isBlank()) return@Continuous Page(emptyList(), null)
            val offset = cont?.toIntOrNull() ?: 0
            val root = gql(
                "fetchPlaylistContentsWithGatedEntityRelations", HASH_PLAYLIST,
                buildJsonObject {
                    put("uri", "spotify:playlist:$pid")
                    put("offset", offset)
                    put("limit", 50)
                }
            ) ?: return@Continuous Page(emptyList(), null)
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
        val root = gql("getTrack", HASH_TRACK, buildJsonObject { put("uri", "spotify:track:$tid") })
            ?: return null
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
            }
        ) ?: return null
        val artist = root.obj("data")?.obj("artistUnion") ?: return null
        return SpotifyMapper.gqlArtist(artist)
    }

    suspend fun artistShelves(id: String): List<Shelf> {
        val aid = SpotifyMapper.bare(id)
        if (aid.isBlank()) return emptyList()
        val shelves = ArrayList<Shelf>()
        val top = (api("/artists/${enc(aid)}/top-tracks") as? JsonObject)?.arr("tracks").orEmpty()
            .mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::track) }
        if (top.isNotEmpty()) shelves.add(Shelf.Lists.Tracks("spotify_artist_top", "Brani popolari", top))
        val albums = (api("/artists/${enc(aid)}/albums?include_groups=album,single&limit=20") as? JsonObject)
            ?.arr("items").orEmpty().mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::album) }
        if (albums.isNotEmpty()) shelves.add(Shelf.Lists.Items("spotify_artist_albums", "Album", albums))
        return CoreFilters.cleanShelves(shelves)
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

