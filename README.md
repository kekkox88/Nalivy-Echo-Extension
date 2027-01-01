# Nalivy Core — Echo Neptune extension

Audio source extension for **Echo Neptune** (and Echo). It runs the Nalivy Core script
(`main.js` 1.3.60, the same code used by Nalivy Modular Edition) on Rhino (JavaScript
engine) and exposes its approved sources:

- Deezer (HQ FLAC / lossy MP3 320, Eclipse personal manifests)
- Arcod (HQ FLAC, public server arcod.xyz, quality 27 then 7)
- Stash Tidal (HQ FLAC DASH up to 24/96 and lossy AAC 320, community relay; needs `hmacSha256` and `base64Encode` in the host)
- Tido (HQ FLAC / lossy AAC, Tidal catalogue, with Monochrome fallback)
- NetEase (HQ FLAC / lossy AAC-MP3)
- JioSaavn (lossy AAC/MP3)
- YouTube Music (lossy AAC/Opus). YouTube Video exact IDs play through the YouTube Music
  player API and googlevideo range checks when the host has no native video extractor.

Matching (1.3.44, 1.3.46, 1.3.47, 1.3.49) is cross-script: pinyin (6722 common hanzi), Cyrillic
(transliteration), kana to romaji, hangul to Revised Romanization and Japanese kanji
(reduced on/kun table) let native-script titles and artists match Latin metadata across
Deezer, Tido, NetEase, JioSaavn and YTM.

Engines: Nuvola Adaptive (default), Nuvola HQ, Nuvola Lossy.

## Synergy with Nalivy Combine (v2.3.0)

- Search returns podcast shows and song candidates together, in one parallel request (podcast
  directory 1.6 s, candidate durations 1.6 s via YouTube Music). A matching podcast never hides
  the candidate shelf that Nalivy Combine uses for audio matches. The shelf is always present.
- Combine passes the track ISRC, album and duration on the native stream; Core uses them in its
  recording matcher and in the cache identity.
- Combine can ask for a short budget (`nc_budget_ms`, clamped 3-18 s) and for a FLAC-only race
  (`nc_lossless_only`): HQ lanes only, no lossy reserve, no lossy rescue, lossy cache and recent
  answers skipped. Quality-first probes use a 6 s FLAC-only request.
- Candidate shelf subtitle is now Italian.

## Unified Core (v2.0.0)

One extension for Echo Neptune: audio and podcasts. Since v2.2.0 Spotify metadata was removed:
use Nalivy Combine for metadata. Nalivy Podcast is no longer needed.

- **Podcasts**: RSS/Atom shows (iTunes directory search, Apple Podcasts top list for your
  country, or a feed URL typed in search). A show is an Echo Playlist (`show:...`), an episode
  is an Echo Track (`ep:...`) and plays the publisher's direct enclosure URL. Followed shows
  stay in Home and Library. Settings: "Podcasts in Home and Search" and "Podcasts at the top
  of Home".
- **Podcast filter**: Spotify podcast shows/episodes that the audio lanes cannot play are removed
  from every metadata shelf, and shelves left empty disappear. Search never asks Spotify for
  shows/episodes.
- **Spotify metadata (login)**: log in from this extension page (Echo login WebView, standard
  Spotify login page without `allow_password=1`): Spotify can use the e-mail code (OTP) step it
  now prefers, and the password step also works. The `sp_dc` session cookie is kept in the
  extension settings and exchanged for a Spotify Web Player token. Search returns tracks,
  artists, playlists and albums; playlists, tracks, albums and artists open with full metadata;
  Home shows the Spotify home shelves and your playlists; Library shows your playlists. With the
  login token, Echo can also edit your Spotify playlists (create, rename/description, delete,
  add, remove and move tracks) with the same operations as the Nalivy app. Logging out clears
  the cookie.
  Since v2.0.2 the bearer token comes from the Spotify Web Player page in Echo's hidden WebView
  (`SpotifyTokenRequest`), because `open.spotify.com/get_access_token` answers 403. The whole
  login cookie is kept in `sp_cookie` (and `sp_dc`), sent in the page request and set by
  page-start JS; a page hook reads the `/api/token` answer and the token answer is kept in the
  settings until it expires. Anonymous answers are ignored. Since v2.0.5 public metadata never
  waits for this WebView: the anonymous embed token is tried first.
- **Spotify metadata (unreleased)**: all metadata now uses the partner GraphQL API (Pathfinder)
  with current Nalivy operation hashes: search, home shelves, tracks, albums, playlists,
  artists and your library. The Spotify Web API is no longer used: it answers 429
  `QUOTA_EXCEEDED` even with the public token and a client token. Playlist edits use the
  GraphQL mutations (`addToPlaylist`, `removeFromPlaylist`, `moveItemsInPlaylist`) and the
  spclient playlist endpoints (create, metadata, rootlist) with the login token and a client
  token, as the Nalivy app does.
- **Core 1.3.52 (v2.0.5)**: YTV exact fallback retries "made for kids" videos (video podcasts)
  with the `IOS_PRODUCER` client after VISIONOS `UNPLAYABLE` (AAC URLs, own User-Agent), so they
  play. Spotify public metadata uses the partner GraphQL API with the embed token for tracks,
  albums, playlists and artists.
- **Core 1.3.51 (v2.0.4)**: YTV exact fallback uses one codec family only (2 probes), a 3000 ms YTV budget and a 9000 ms YouTube cap, with safe `[YT-VIDEO]` diagnostics. Public Spotify metadata now runs on the anonymous embed token (`open.spotify.com/embed/...`), so search, tracks, albums, artists, playlists and new releases load without login; the user token is read synchronously from the first authenticated API request, with a 26 s timeout, and `/me/playlists` needs the login token.
- **Core 1.3.50 (v2.0.3)**: when GD Studio is down, held or times out, NetEase falls back to
  Meting (`qijieya`, br=999 FLAC / br=320 MP3) with a file probe, so NetEase FLAC tracks do not
  fall to YTM Opus. YTV exact video IDs use the YTM player API fallback when the host does not
  expose native video extraction (Echo / Nalivy app).
- **Playback**: Spotify tracks play through the Nalivy Core audio lanes (`main.js`), enriched
  with ISRC and duration when Spotify is logged in. Search falls back to title/artist candidates
  when Spotify metadata is off or not available, so Combine still works when Nalivy Core is used
  as a stream extension.

## How it works

`main.js` is a Nalivy extension script. It expects a `myspoti` host object with
`http`, `settings`, `storage`, `util` (SHA-1, SHA-256, sleep), `network`, `log`,
`provide` and `on`. Echo extensions have no JavaScript engine, so this extension
adds one:

- `ext/.../NalivyJsHost.java` — Rhino host, `myspoti` bridge, blocking HTTP client,
  and calls to the `audio-source` / `download-source` hooks.
- `ext/.../MainJs.java` — generated copy of `base/nalivy-core/main.js` (chunked Java
  string, so the script is always inside the APK). Regenerate it with
  `python tools/gen_mainjs.py`.
- `ext/.../NalivyCoreExtension.kt` — Echo `TrackClient` + `SearchFeedClient` +
  `NetworkConnectionProvider`:
  - `loadSearchFeed(query)` returns candidate tracks that split the query into
    title + artist (Combine sends `"Title Artist"` and keeps the candidate that
    matches the metadata track). One YouTube Music search (`yt-durations` hook)
    reads the real track length for the candidates whose title and artist match
    strictly, so Combine and the audio lanes also check durations.
  - `loadTrack(track)` returns one server streamable with the track metadata in
    its extras.
  - `loadStreamableMedia(streamable)` calls `audio-source` (or `download-source`
    when downloading) and maps the answer to an Echo HTTP source.
  - It sends the same time budget fields as the Nalivy app (`_nalivyAudioBudgetMs`,
    `_nalivyAudioDeadline`, `_nalivyPlaybackFirst`; audio budget 18 s).
  - Host HTTP does not follow redirects: 3xx answers keep `Location` (Meting 302 to
    the CDN, googlevideo hops) and no audio bytes are read into memory.
  - Matching is strict on artist: a song with the right title by another artist is
    never played. Duration is compared when known.
  - Lane order (`laneOrder`): fastest lanes first. In HQ-first engines all HQ lanes come first
    (Neptune, NetEase HQ, Deezer HQ, Tido HQ), then the lossy lanes (JioSaavn, NetEase lossy,
    Deezer lossy, YouTube Music, Tido lossy). No lossy lane can use the HQ budget before a FLAC answer.
    Lossy engines: JioSaavn, NetEase lossy, Deezer lossy, YouTube Music, Tido lossy:
    the 320 kbps AAC/MP3 lanes come first, then YouTube Opus (~160 kbps, best quality
    per byte) as fallback.
  - Echo injects the network state. It is exposed as `myspoti.network.metered`
    (true on mobile data, false on Wi-Fi), so Nuvola Adaptive picks HQ on Wi-Fi
    and lossy on mobile data.

## Use with Combine (recommended)

1. Install and enable a metadata extension (for example Deezer, YouTube Music or Spotify).
2. Install this extension (`NalivyCore-*.eapk`) in Echo: Extensions → import file.
3. Enable it, then open **Combine** settings:
   - Metadata Extension: your metadata provider.
   - Preferred Stream Extension: **Nalivy Core**.
4. Play a song. Combine searches Nalivy Core, matches title and artist, and plays
   the audio that Nalivy Core resolves (HQ first on Wi-Fi with Nuvola Adaptive).

## Icon

Echo Neptune shows the extension icon from the `icon_url` metadata value
(`extIconUrl` in `gradle.properties`). It must be a reachable image URL; the
local APK icon (`app/src/main/res/drawable-nodpi/ic_extension.png`) is not used
by Echo Neptune. The value points to `icon.png` in this public repository.

## Settings

- Engine and quality (Nuvola Adaptive, Nuvola HQ, Nuvola Lossy)
- Follow Echo quality (default off): when on, Echo's Stream Quality and Unmetered
  Stream Quality pick the engine. highest = Nuvola HQ, medium = Nuvola Adaptive,
  lowest = Nuvola Lossy. On Wi-Fi the unmetered value wins when it is not "off".
- Song cache
- One switch per source (Deezer, Arcod, Stash Tidal, Tido, NetEase, JioSaavn, YouTube Music), all on by default.
  Tido also falls back to Monochrome (Tidal catalogue) and NetEase/Meting. YouTube Video is off:
  Echo Neptune has no pipe extractor.
- Debug log

Smart Queue is off in Echo: Echo gives no hook to prepare the next queue song.
The script still accepts the `smartQueue` setting for future use.

Lane cooldown, lane ranking and the song cache stay active: the script storage
is the SharedPreferences of this extension.
Since 1.3.49 a bracket opening/ending note (Spotify) does not relax the artist gate, and a weak artist needs duration within 4 s. Since 1.3.48 the lane ranking also saves the measured good lane times
(`nc_lane_good_v1`, 10 minutes), so the fastest lane is tried first after a restart.

- The log always gets one `[NC-LANES]` line per call (no debug setting needed): engine, result, winner, the effective lane order and the real time of each lane (`lane:ms`, `lane:skip` for a lane skipped for lack of time). Use this line to tune the expected lane times (`SPEED`) and the lane caps (`LANE_FLOOR`) with real data.
- A lane that uses its full time and misses goes behind every fresh lane (lossy rescue included) and rests 3 minutes when it was slow (4 s or more), so a dead or timing-out lane does not hold the lossy answer back on every song. A fast miss (Neptune 1 ms, NetEase catalogue miss) does not rest the lane. The NetEase HQ lane has 2500 ms for the stream URL and 2500 ms for the catalogue search (lane cap 4 s).
- In an HQ engine a lossy answer stays in the song cache only 2 minutes instead of 30, so a song that should play FLAC (Nalivy Neptune, NetEase, Tido) replays FLAC.
- Start-up warm-up: the `status` hook (run in the background when the extension starts) sends one parallel probe batch to Tido, NetEase and the Neptune catalogue (`[NC-WARM]` in the log). A host in outage rests before the first song, so the first track does not wait 3.8 s for Tido. The Tido fallback rest is 60 s instead of 5 minutes, so Meting/Monochrome FLAC can still answer while the Tido host is down.

## Build

```bash
./gradlew :ext:test :app:assembleDebug
cp app/build/outputs/apk/debug/app-debug.apk NalivyCore.eapk
```

The GitHub workflow in `.github/workflows/build.yml` runs the same steps and uploads
the `.eapk` artifact.

## Update the script

Copy `base/nalivy-core/main.js` from Nalivy into `ext/src/main/resources/nalivy/main.js`
and regenerate `MainJs.java`:

```bash
python tools/gen_mainjs.py [path/to/main.js]
```

## Credits and license

Nalivy Core, derived from Aura Eclipse · Nuvola, by kekkox88 and contributors.
YouTube Music / Video part: YouTube Music Download Helper, Copyright (C) 2026 y-exe.
GPL-3.0 — see `LICENSE.md` and the header inside `main.js`.
