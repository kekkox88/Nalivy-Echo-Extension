package dev.brahmkshatriya.echo.extension.nalivycore

import dev.brahmkshatriya.echo.common.models.Album
import dev.brahmkshatriya.echo.common.models.EchoMediaItem
import dev.brahmkshatriya.echo.common.models.Playlist
import dev.brahmkshatriya.echo.common.models.Shelf
import dev.brahmkshatriya.echo.common.models.Track

/**
 * Shared rules for the unified Nalivy Core extension:
 * - podcast items (shows and episodes from RSS) are routed and filtered in one place;
 * - metadata shelves keep only playable music items, and empty shelves disappear;
 * - podcast shelves go after the music shelves, or before them when the user asks for it.
 */
internal object CoreFilters {
    const val PODCAST_SHOW_PREFIX = "show:"
    const val PODCAST_EPISODE_PREFIX = "ep:"

    fun isPodcastShow(playlist: Playlist): Boolean =
        playlist.id.startsWith(PODCAST_SHOW_PREFIX) && playlist.extras["feed"]?.startsWith("http") == true

    fun isPodcastEpisode(track: Track): Boolean =
        track.id.startsWith(PODCAST_EPISODE_PREFIX) ||
            track.extras["enc"]?.startsWith("http") == true

    /** Podcast items from a metadata provider (Spotify shows/episodes) cannot play through the audio lanes. */
    fun isUnreachablePodcast(item: EchoMediaItem): Boolean = when (item) {
        is Album -> item.type == Album.Type.Show || item.id.startsWith("spotify:show:")
        is Playlist -> item.id.startsWith("spotify:show:") ||
            item.extras["type"].equals("show", true) || item.extras["type"].equals("podcast", true)
        is Track -> item.type == Track.Type.Podcast || item.id.startsWith("spotify:episode:")
        else -> false
    }

    /** Removes unreachable podcast items from a shelf; a shelf left empty from a non-empty one disappears. */
    fun cleanShelf(shelf: Shelf): Shelf? = when (shelf) {
        is Shelf.Lists.Items -> {
            val kept = shelf.list.filterNot { isUnreachablePodcast(it) }
            if (kept.isEmpty() && shelf.list.isNotEmpty()) null else shelf.copy(list = kept)
        }
        is Shelf.Lists.Tracks -> {
            val kept = shelf.list.filterNot { isUnreachablePodcast(it) }
            if (kept.isEmpty() && shelf.list.isNotEmpty()) null else shelf.copy(list = kept)
        }
        is Shelf.Item -> if (isUnreachablePodcast(shelf.media)) null else shelf
        else -> shelf
    }

    fun cleanShelves(shelves: List<Shelf>): List<Shelf> = shelves.mapNotNull { cleanShelf(it) }

    /** Music shelves plus podcast shelves, filtered, in the order chosen by the "podcastTop" setting. */
    fun mergeShelves(music: List<Shelf>, podcasts: List<Shelf>, podcastsAtTop: Boolean): List<Shelf> {
        val cleanMusic = cleanShelves(music)
        val cleanPodcasts = cleanShelves(podcasts)
        return if (podcastsAtTop) cleanPodcasts + cleanMusic else cleanMusic + cleanPodcasts
    }

}
