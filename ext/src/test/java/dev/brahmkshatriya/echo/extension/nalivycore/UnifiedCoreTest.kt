package dev.brahmkshatriya.echo.extension.nalivycore

import dev.brahmkshatriya.echo.common.models.Album
import dev.brahmkshatriya.echo.common.models.Artist
import dev.brahmkshatriya.echo.common.models.Playlist
import dev.brahmkshatriya.echo.common.models.Shelf
import dev.brahmkshatriya.echo.common.models.Track
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UnifiedCoreTest {

    private fun obj(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    // ── Podcast filter ──────────────────────────────────────────────────────────

    @Test
    fun spotifyPodcastItemsAreUnreachable() {
        assertTrue(CoreFilters.isUnreachablePodcast(Album(id = "spotify:album:1", title = "Show", type = Album.Type.Show)))
        assertTrue(CoreFilters.isUnreachablePodcast(Playlist(id = "spotify:playlist:show1", title = "S", isEditable = false, extras = mapOf("type" to "show"))))
        assertTrue(CoreFilters.isUnreachablePodcast(Playlist(id = "spotify:show:1", title = "S", isEditable = false)))
        assertTrue(CoreFilters.isUnreachablePodcast(Track(id = "spotify:episode:e1", title = "Ep", type = Track.Type.Podcast)))
        assertTrue(CoreFilters.isUnreachablePodcast(Track(id = "spotify:track:e1", title = "Ep", type = Track.Type.Podcast)))
        assertTrue(CoreFilters.isUnreachablePodcast(Track(id = "spotify:episode:e1", title = "Ep")))
        assertFalse(CoreFilters.isUnreachablePodcast(Track(id = "spotify:track:t1", title = "Song")))
        assertFalse(CoreFilters.isUnreachablePodcast(Playlist(id = "spotify:playlist:p1", title = "List", isEditable = false)))
        assertFalse(CoreFilters.isUnreachablePodcast(Artist(id = "spotify:artist:a1", name = "A")))
        // RSS shows are reachable and must stay.
        assertFalse(CoreFilters.isUnreachablePodcast(Playlist(id = "show:abc", title = "RSS", isEditable = false, extras = mapOf("feed" to "https://feed.test/rss"))))
    }

    @Test
    fun cleanShelvesDropsUnreachablePodcastsAndEmptyShelves() {
        val okTrack = Track(id = "spotify:track:t1", title = "Song")
        val okShow = Playlist(id = "show:abc", title = "RSS", isEditable = false, extras = mapOf("feed" to "https://feed.test/rss"))
        val spotifyShow = Playlist(id = "spotify:show:1", title = "Bad", isEditable = false)
        val onlyBad = Shelf.Lists.Items("only_bad", "Bad", listOf(spotifyShow))
        val mixed = Shelf.Lists.Items("mixed", "Mixed", listOf(spotifyShow, okShow))
        val tracks = Shelf.Lists.Tracks("tracks", "Tracks", listOf(okTrack))
        val cleaned = CoreFilters.cleanShelves(listOf(onlyBad, mixed, tracks))
        assertEquals(listOf("mixed", "tracks"), cleaned.map { it.id })
        val mixedList = (cleaned[0] as Shelf.Lists.Items).list
        assertEquals(listOf("show:abc"), mixedList.map { it.id })
    }

    @Test
    fun mergeShelvesPutsPodcastsAfterMusicOrBeforeIt() {
        val music = listOf(Shelf.Lists.Tracks("music", "Music", listOf(Track(id = "spotify:track:t1", title = "Song"))))
        val podcasts = listOf(Shelf.Lists.Items("podcast_followed", "I tuoi podcast", listOf(
            Playlist(id = "show:abc", title = "RSS", isEditable = false, extras = mapOf("feed" to "https://feed.test/rss"))
        )))
        assertEquals(listOf("music", "podcast_followed"), CoreFilters.mergeShelves(music, podcasts, false).map { it.id })
        assertEquals(listOf("podcast_followed", "music"), CoreFilters.mergeShelves(music, podcasts, true).map { it.id })
        assertEquals(listOf("music"), CoreFilters.mergeShelves(music, emptyList(), false).map { it.id })
    }

    // ── Spotify login helpers ───────────────────────────────────────────────────

    @Test
    fun loginStopMatchesOpenAndStatusPagesOnly() {
        assertTrue(CoreFilters.isSpotifyLoginStop("https://open.spotify.com/"))
        assertTrue(CoreFilters.isSpotifyLoginStop("https://open.spotify.com/home"))
        assertTrue(CoreFilters.isSpotifyLoginStop("https://accounts.spotify.com/it/status"))
        assertTrue(CoreFilters.isSpotifyLoginStop("https://accounts.spotify.com/status?flow_id=x"))
        assertFalse(CoreFilters.isSpotifyLoginStop("https://accounts.spotify.com/it/login?allow_password=1"))
        assertFalse(CoreFilters.isSpotifyLoginStop("https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F"))
        assertFalse(CoreFilters.isSpotifyLoginStop("https://open.spotify.com.evil.net/"))
        assertFalse(CoreFilters.isSpotifyLoginStop("http://open.spotify.com/"))
        assertFalse(CoreFilters.isSpotifyLoginStop("https://example.com/"))
    }

    @Test
    fun cookieValueReadsOnlyTheNamedSafeCookie() {
        val raw = "sp_t=1; sp_dc=AQC_valid-123; sp_key=zzz"
        assertEquals("AQC_valid-123", CoreFilters.cookieValue(raw, "sp_dc"))
        assertNull(CoreFilters.cookieValue(raw, "missing"))
        assertNull(CoreFilters.cookieValue(null, "sp_dc"))
        assertNull(CoreFilters.cookieValue("sp_dc=; a=1", "sp_dc"))
        assertNull(CoreFilters.cookieValue("sp_dc=bad\u0001value", "sp_dc"))
    }

    // ── Spotify Web Player token ────────────────────────────────────────────────

    @Test
    fun webTokenParsesOnlyUserTokens() {
        val client = SpotifyClient(cookie = { "sp_dc=abc" })
        val token = client.parseWebToken("{\"accessToken\":\"BQ1\",\"accessTokenExpirationTimestampMs\":2000000000000,\"clientId\":\"65b7\",\"isAnonymous\":false}")
        assertNotNull(token)
        assertEquals("BQ1", token!!.access)
        assertEquals(2000000000000L, token.until)
        assertEquals("65b7", token.clientId)
        assertNull(client.parseWebToken("{\"accessToken\":\"ANON\",\"isAnonymous\":true}"))
        assertNull(client.parseWebToken("{\"error\":\"blocked\"}"))
        assertNull(client.parseWebToken(null))
    }

    @Test
    fun tokenPayloadIsSavedAndAnonymousIsRejected() {
        var saved: String? = "old"
        val client = SpotifyClient(cookie = { "sp_dc=abc" }, storedToken = { saved }, saveToken = { saved = it })
        val payload = "{\"accessToken\":\"BQ2\",\"accessTokenExpirationTimestampMs\":2000000000000,\"clientId\":\"c\",\"isAnonymous\":false}"
        assertTrue(client.acceptToken(payload))
        assertEquals(payload, saved)
        assertFalse(client.acceptToken("{\"accessToken\":\"ANON\",\"isAnonymous\":true}"))
        assertEquals(payload, saved)
        client.reset()
        assertNull(saved)
    }

    @Test
    fun tokenWebViewRequestKeepsCookieAndStopsOnFirstApiCall() {
        val req = SpotifyTokenRequest("sp_dc-value")
        assertEquals("https://open.spotify.com/", req.initialUrl.url)
        assertEquals("sp_dc=sp_dc-value", req.initialUrl.lowerCaseHeaders["cookie"])
        assertTrue(req.initialUrl.lowerCaseHeaders.containsKey("user-agent"))
        // Stop on the page's authenticated API request, not on the token endpoint.
        assertTrue(req.stopUrlRegex.matches("https://api-partner.spotify.com/pathfinder/v1/query"))
        assertTrue(req.stopUrlRegex.matches("https://api.spotify.com/v1/me"))
        assertTrue(req.stopUrlRegex.matches("https://spclient.wikimedia.org/"))
        assertFalse(req.stopUrlRegex.matches("https://open.spotify.com/api/token"))
        assertFalse(req.stopUrlRegex.matches("https://open.spotify.com/"))
        assertFalse(req.stopUrlRegex.matches("https://api.spotify.com.evil.net/x"))
        val hook = req.javascriptToEvaluateOnPageStart
        assertTrue(hook.contains("sp_dc=sp_dc-value; path=/; secure"))
        assertTrue(hook.contains("/api/token"))
        assertTrue(hook.contains("isAnonymous"))
        assertTrue(hook.contains("authorization"))
        // Synchronous read: the hidden WebView can be detached before the stop callback.
        assertTrue(req.javascriptToEvaluate.startsWith("function"))
        assertFalse(req.javascriptToEvaluate.contains("setTimeout"))
        assertTrue(req.javascriptToEvaluate.contains("__ncBearer"))
        assertTrue(SpotifyTokenRequest.pageStartHook("a\"b").contains("a\\\"b"))
    }

    @Test
    fun publicEmbedTokenParsesAnonymousSessionAndPage() {
        val client = SpotifyClient(cookie = { null })
        val token = client.parsePublicToken("{\"accessToken\":\"PUB\",\"accessTokenExpirationTimestampMs\":2000000000000,\"isAnonymous\":true}")
        assertNotNull(token)
        assertEquals("PUB", token!!.access)
        assertEquals(2000000000000L, token.until)
        val html = "<html><script id=\"__NEXT_DATA__\" type=\"application/json\">" +
            "{\"props\":{\"pageProps\":{\"state\":{\"settings\":{\"session\":{\"accessToken\":\"EMB\",\"accessTokenExpirationTimestampMs\":2000000000000,\"isAnonymous\":true}}}}}}" +
            "</script></html>"
        val page = client.publicTokenFromPage(html, 1000L)
        assertNotNull(page)
        assertEquals("EMB", page!!.access)
        assertNull(client.publicTokenFromPage("<html></html>", 1000L))
        assertNull(client.publicTokenFromPage(null, 1000L))
    }

    // ── Spotify JSON mapping ────────────────────────────────────────────────────

    @Test
    fun trackMapsToPlayableSong() {
        val track = SpotifyMapper.track(obj("""
            {"id":"4cOdK2wGLETKBW3PvgPWqT","name":"Never Gonna Give You Up","type":"track","duration_ms":213573,
             "explicit":false,"track_number":1,"disc_number":1,"external_ids":{"isrc":"GBARL9300135"},
             "artists":[{"id":"0gxyHStUsqpMadRV0Di1Qt","name":"Rick Astley"}],
             "album":{"id":"6nX5Ou4XjRQx5vX3m3Vj8W","name":"Whenever You Need Somebody","album_type":"album",
                      "release_date":"1987-11-12","images":[{"url":"https://i.scdn.co/image/cover"}]},
             "images":[]}
        """.trimIndent()))
        assertNotNull(track)
        track!!
        assertEquals("spotify:track:4cOdK2wGLETKBW3PvgPWqT", track.id)
        assertEquals("Never Gonna Give You Up", track.title)
        assertEquals(Track.Type.Song, track.type)
        assertEquals(213573L, track.duration)
        assertEquals("GBARL9300135", track.isrc)
        assertEquals("Rick Astley", track.artists.first().name)
        assertEquals("spotify:artist:0gxyHStUsqpMadRV0Di1Qt", track.artists.first().id)
        assertEquals("spotify:album:6nX5Ou4XjRQx5vX3m3Vj8W", track.album?.id)
        assertEquals(1987, track.album?.releaseDate?.year)
        assertTrue(track.cover.toString().contains("i.scdn.co") || track.cover != null)
        assertEquals("spotify:track:4cOdK2wGLETKBW3PvgPWqT", track.extras["uri"])
    }

    @Test
    fun episodeMapsToPodcastTrackSoTheFilterRemovesIt() {
        val episode = SpotifyMapper.track(obj("""
            {"id":"e1","name":"Episode","type":"episode","duration_ms":600000,
             "artists":[{"id":"a1","name":"Show"}],"images":[{"url":"https://i.scdn.co/image/ep"}]}
        """.trimIndent()))
        assertNotNull(episode)
        assertEquals("spotify:episode:e1", episode!!.id)
        assertEquals(Track.Type.Podcast, episode.type)
        assertTrue(CoreFilters.isUnreachablePodcast(episode))
    }

    @Test
    fun playlistAlbumArtistMapToEchoModels() {
        val playlist = SpotifyMapper.playlist(obj("""
            {"id":"37i9dQZF1DXcBWIGoYBM5M","name":"Today's Top Hits","public":false,"description":"Top hits",
             "owner":{"display_name":"Spotify"},"tracks":{"total":50},"images":[{"url":"https://i.scdn.co/image/p"}]}
        """.trimIndent()))
        assertNotNull(playlist)
        assertEquals("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M", playlist!!.id)
        assertEquals("Today's Top Hits", playlist.title)
        assertEquals("Spotify", playlist.authors.first().name)
        assertEquals(50L, playlist.trackCount)
        assertTrue(playlist.isPrivate)
        assertFalse(playlist.isFollowable)

        val album = SpotifyMapper.album(obj("""
            {"id":"al1","name":"Single","album_type":"single","total_tracks":2,"release_date":"2020-05-01",
             "artists":[{"id":"a1","name":"Artist"}],"images":[{"url":"https://i.scdn.co/image/a"}]}
        """.trimIndent()))
        assertNotNull(album)
        assertEquals(Album.Type.Single, album!!.type)
        assertEquals(2020, album.releaseDate?.year)
        assertEquals(2L, album.trackCount)

        val artist = SpotifyMapper.artist(obj("""
            {"id":"a1","name":"Artist","followers":{"total":1234},"images":[{"url":"https://i.scdn.co/image/ar"}]}
        """.trimIndent()))
        assertNotNull(artist)
        assertEquals("spotify:artist:a1", artist!!.id)
        assertEquals("Artist", artist.name)
        assertEquals("1234 follower", artist.subtitle)
    }

    @Test
    fun graphqlPlaylistReadsCurrentImagesShapeAndEditCapability() {
        val playlist = SpotifyMapper.gqlPlaylist(obj("""
            {"uri":"spotify:playlist:4WOZbkECRdV92Qntfh0tfw","name":"Mia lista","description":"<b>desc</b>",
             "ownerV2":{"data":{"name":"Giacomo","uri":"spotify:user:giacomo"}},
             "images":{"items":[{"sources":[{"height":640,"url":"https://mosaic.scdn.co/640/x"}]}]},
             "content":{"totalCount":12},
             "currentUserCapabilities":{"canEditItems":true,"canEditMetadata":false}}
        """.trimIndent()))
        assertNotNull(playlist)
        assertTrue(playlist!!.isEditable)
        assertEquals(12L, playlist.trackCount)
        assertEquals("desc", playlist.description)
        assertTrue(playlist.cover != null)
        val readOnly = SpotifyMapper.gqlPlaylist(obj("""
            {"uri":"spotify:playlist:abc","name":"Altrui","currentUserCapabilities":{"canEditItems":false}}
        """.trimIndent()))
        assertNotNull(readOnly)
        assertFalse(readOnly!!.isEditable)
    }

    @Test
    fun graphqlAlbumAcceptsAlbumTypeField() {
        val album = SpotifyMapper.gqlAlbum(obj("""
            {"uri":"spotify:album:al1","name":"EP Test","albumType":"SINGLE",
             "artists":{"items":[{"uri":"spotify:artist:a1","profile":{"name":"Artist"}}]}}
        """.trimIndent()))
        assertNotNull(album)
        assertEquals(Album.Type.Single, album!!.type)
    }

    @Test
    fun graphqlEntitiesMapToEchoModels() {
        val track = SpotifyMapper.gqlTrack(obj("""
            {"uri":"spotify:track:7i8Er4LumB8lnNHwEMO1i2","name":"Amica","duration":{"totalMilliseconds":232091},
             "trackNumber":1,"discNumber":1,"contentRating":{"label":"NONE"},
             "albumOfTrack":{"uri":"spotify:album:4vhF3wnRk7dodcMLoYGzvA","name":"Amica","type":"SINGLE",
               "date":{"isoString":"2026-09-18T00:00:00Z"},
               "coverArt":{"sources":[{"height":300,"url":"https://i.scdn.co/image/cover"}]}},
             "artists":{"items":[{"uri":"spotify:artist:0EqkKYDK9EkKY5N7zU3FPv","profile":{"name":"Annalisa"}}]}}
        """.trimIndent()))
        assertNotNull(track)
        assertEquals("spotify:track:7i8Er4LumB8lnNHwEMO1i2", track!!.id)
        assertEquals("Amica", track.title)
        assertEquals(232091L, track.duration)
        assertEquals("spotify:album:4vhF3wnRk7dodcMLoYGzvA", track.album?.id)
        assertEquals(Album.Type.Single, track.album?.type)
        assertEquals(2026, track.album?.releaseDate?.year)
        assertEquals("Annalisa", track.artists.first().name)
        assertEquals(1L, track.albumOrderNumber)

        val album = SpotifyMapper.gqlAlbum(obj("""
            {"uri":"spotify:album:4vhF3wnRk7dodcMLoYGzvA","name":"Amica","type":"SINGLE","label":"Warner Music",
             "date":{"isoString":"2026-09-18T00:00:00Z"},"tracksV2":{"totalCount":1},
             "coverArt":{"sources":[{"height":640,"url":"https://i.scdn.co/image/a"}]},
             "artists":{"items":[{"uri":"spotify:artist:0EqkKYDK9EkKY5N7zU3FPv","profile":{"name":"Annalisa"}}]}}
        """.trimIndent()))
        assertNotNull(album)
        assertEquals(Album.Type.Single, album!!.type)
        assertEquals(1L, album.trackCount)
        assertEquals("Warner Music", album.label)

        val playlist = SpotifyMapper.gqlPlaylist(obj("""
            {"uri":"spotify:playlist:4WOZbkECRdV92Qntfh0tfw","name":"Il meglio di Annalisa","description":"",
             "ownerV2":{"data":{"name":"Giacomo Savardi"}},"content":{"totalCount":53},
             "images":{"items":[{"sources":[{"height":640,"url":"https://mosaic.scdn.co/640/x"}]}]}}
        """.trimIndent()))
        assertNotNull(playlist)
        assertEquals("spotify:playlist:4WOZbkECRdV92Qntfh0tfw", playlist!!.id)
        assertEquals(53L, playlist.trackCount)
        assertEquals("Giacomo Savardi", playlist.authors.first().name)

        val artist = SpotifyMapper.gqlArtist(obj("""
            {"uri":"spotify:artist:0TnOYISbd1XYRBk9myaseg","profile":{"name":"Pitbull"},"stats":{"followers":13855914},
             "visuals":{"avatarImage":{"sources":[{"height":640,"url":"https://i.scdn.co/image/ar"}]}}}
        """.trimIndent()))
        assertNotNull(artist)
        assertEquals("Pitbull", artist!!.name)
        assertEquals("13855914 follower", artist.subtitle)
    }

    // ── Podcast RSS parse ───────────────────────────────────────────────────────

    @Test
    fun rssFeedParsesShowAndEpisodes() {
        val xml = """
            <?xml version="1.0" encoding="UTF-8"?>
            <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
              <channel>
                <title>Test Show</title>
                <itunes:author>Test Author</itunes:author>
                <itunes:image href="https://feed.test/cover.jpg"/>
                <description>Show description</description>
                <item>
                  <title>Episode One</title>
                  <guid>guid-1</guid>
                  <enclosure url="https://cdn.test/ep1.mp3" type="audio/mpeg"/>
                  <itunes:duration>01:02:03</itunes:duration>
                  <pubDate>Mon, 01 Jan 2024 10:00:00 GMT</pubDate>
                  <description>First episode</description>
                </item>
                <item>
                  <title>No audio</title>
                  <guid>guid-2</guid>
                </item>
              </channel>
            </rss>
        """.trimIndent()
        val (show, episodes) = RssFeed.parse(xml, "https://feed.test/rss")
        assertEquals("Test Show", show.title)
        assertEquals("Test Author", show.author)
        assertEquals("https://feed.test/cover.jpg", show.artwork)
        assertEquals(1, episodes.size)
        val ep = episodes[0]
        assertTrue(ep.id.startsWith("ep:"))
        assertEquals("Episode One", ep.title)
        assertEquals("https://cdn.test/ep1.mp3", ep.enclosure)
        assertEquals(3723000L, ep.durationMs)
        assertEquals(RssFeed.showId("https://feed.test/rss"), RssFeed.showId("https://feed.test/rss"))
        assertTrue(RssFeed.showId("https://feed.test/rss").startsWith("show:"))
    }
}
