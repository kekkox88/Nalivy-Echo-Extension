package dev.brahmkshatriya.echo.extension.nalivycore

import dev.brahmkshatriya.echo.common.helpers.Page
import dev.brahmkshatriya.echo.common.helpers.PagedData
import dev.brahmkshatriya.echo.common.models.Album
import dev.brahmkshatriya.echo.common.models.Artist
import dev.brahmkshatriya.echo.common.models.Date
import dev.brahmkshatriya.echo.common.models.ImageHolder.Companion.toImageHolder
import dev.brahmkshatriya.echo.common.models.Playlist
import dev.brahmkshatriya.echo.common.models.Shelf
import dev.brahmkshatriya.echo.common.models.Track
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale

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
}

/**
 * Spotify metadata through the Web API. Login comes from Echo's login WebView: the sp_dc
 * session cookie is stored in the extension settings and exchanged for a bearer token.
 * No login: public search and explore stay off; podcasts and audio lanes still work.
 */
class SpotifyClient(private val cookie: () -> String?) {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    @Volatile private var token: String? = null
    @Volatile private var tokenUntil = 0L
    @Volatile private var failedUntil = 0L

    fun loggedIn(): Boolean = !cookie().isNullOrBlank()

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

    @Synchronized
    private fun token(): String? {
        val now = System.currentTimeMillis()
        token?.let { if (now < tokenUntil - 60_000L) return it }
        // A failed token request is not retried on every call: one minute of rest.
        if (now < failedUntil) return null
        val dc = cookie()?.trim().orEmpty()
        val headers = linkedMapOf(
            "Accept" to "application/json",
            "app-platform" to "WebPlayer",
            "Referer" to "https://open.spotify.com/"
        )
        if (dc.isNotBlank()) headers["Cookie"] = "sp_dc=$dc"
        val (code, text) = http(
            "https://open.spotify.com/get_access_token?reason=transport&productType=web_player",
            headers = headers
        )
        if (code !in 200..299) { failedUntil = now + 60_000L; return null }
        val obj = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: run {
            failedUntil = now + 60_000L
            null
        } ?: return null
        val access = obj.str("accessToken").ifBlank { obj.str("access_token") }
        if (access.isBlank()) { failedUntil = now + 60_000L; return null }
        failedUntil = 0L
        token = access
        tokenUntil = (obj["accessTokenExpirationTimestampMs"] as? JsonPrimitive)?.contentOrNull?.toLongOrNull()
            ?: (now + 30 * 60_000L)
        return access
    }

    private fun api(path: String, method: String = "GET", body: String? = null): JsonElement? {
        val t = token() ?: return null
        val (code, text) = http("https://api.spotify.com/v1$path", method, mapOf("Authorization" to "Bearer $t"), body)
        if (code !in 200..299) return null
        if (text.isBlank()) return JsonNull
        return runCatching { json.parseToJsonElement(text) }.getOrNull()
    }

    private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

    fun searchShelves(query: String): List<Shelf> {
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

    private fun userPlaylistsShelf(): Shelf? {
        if (!loggedIn()) return null
        val root = api("/me/playlists?limit=20") as? JsonObject ?: return null
        val items = root.arr("items").orEmpty().mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::playlist) }
        return if (items.isEmpty()) null else Shelf.Lists.Items(
            "spotify_my_playlists", "Le tue playlist", items, type = Shelf.Lists.Type.Grid
        )
    }

    fun homeShelves(): List<Shelf> {
        val shelves = ArrayList<Shelf>()
        userPlaylistsShelf()?.let { shelves.add(it) }
        val fresh = (api("/browse/new-releases?limit=20") as? JsonObject)?.obj("albums")?.arr("items").orEmpty()
            .mapNotNull { (it as? JsonObject)?.let(SpotifyMapper::album) }
        if (fresh.isNotEmpty()) {
            shelves.add(Shelf.Lists.Items("spotify_new_releases", "Nuove uscite", fresh))
        }
        return CoreFilters.cleanShelves(shelves)
    }

    fun libraryShelves(): List<Shelf> = CoreFilters.cleanShelves(listOfNotNull(userPlaylistsShelf()))

    fun loadPlaylist(id: String): Playlist? {
        val pid = SpotifyMapper.bare(id)
        if (pid.isBlank()) return null
        return (api("/playlists/${enc(pid)}") as? JsonObject)?.let(SpotifyMapper::playlist)
    }

    fun playlistTracks(id: String): PagedData<Track> {
        val pid = SpotifyMapper.bare(id)
        return PagedData.Continuous { cont ->
            if (pid.isBlank()) return@Continuous Page(emptyList(), null)
            val offset = cont?.toIntOrNull() ?: 0
            val root = api("/playlists/${enc(pid)}/tracks?limit=100&offset=$offset") as? JsonObject
                ?: return@Continuous Page(emptyList(), null)
            val tracks = root.arr("items").orEmpty().mapNotNull { el ->
                val item = el as? JsonObject ?: return@mapNotNull null
                if ((item["is_local"] as? JsonPrimitive)?.booleanOrNull == true) return@mapNotNull null
                val t = item.obj("track") ?: return@mapNotNull null
                val mapped = SpotifyMapper.track(t) ?: return@mapNotNull null
                if (CoreFilters.isUnreachablePodcast(mapped)) null else mapped
            }
            val next = (root["next"] as? JsonPrimitive)?.contentOrNull
            Page(tracks, if (next.isNullOrBlank()) null else (offset + 100).toString())
        }
    }

    fun loadTrack(id: String): Track? {
        val tid = SpotifyMapper.bare(id)
        if (tid.isBlank()) return null
        return (api("/tracks/${enc(tid)}") as? JsonObject)?.let { SpotifyMapper.track(it) }
    }

    fun loadAlbum(id: String): Album? {
        val aid = SpotifyMapper.bare(id)
        if (aid.isBlank()) return null
        return (api("/albums/${enc(aid)}") as? JsonObject)?.let(SpotifyMapper::album)
    }

    fun albumTracks(id: String): PagedData<Track> {
        val aid = SpotifyMapper.bare(id)
        var albumJson: JsonObject? = null
        return PagedData.Continuous { cont ->
            if (aid.isBlank()) return@Continuous Page(emptyList(), null)
            if (albumJson == null) albumJson = api("/albums/${enc(aid)}") as? JsonObject
            val offset = cont?.toIntOrNull() ?: 0
            val root = api("/albums/${enc(aid)}/tracks?limit=50&offset=$offset") as? JsonObject
                ?: return@Continuous Page(emptyList(), null)
            val tracks = root.arr("items").orEmpty().mapNotNull { el ->
                val t = el as? JsonObject ?: return@mapNotNull null
                SpotifyMapper.track(t, albumJson)
            }
            val next = (root["next"] as? JsonPrimitive)?.contentOrNull
            Page(tracks, if (next.isNullOrBlank()) null else (offset + 50).toString())
        }
    }

    fun loadArtist(id: String): Artist? {
        val aid = SpotifyMapper.bare(id)
        if (aid.isBlank()) return null
        return (api("/artists/${enc(aid)}") as? JsonObject)?.let(SpotifyMapper::artist)
    }

    fun artistShelves(id: String): List<Shelf> {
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
