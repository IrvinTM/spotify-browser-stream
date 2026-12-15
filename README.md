# spotify-browser-stream

Listen to Spotify, in **lossless quality, from nothing but a web browser**, on a network that blocks Spotify.

Spotify runs on a Linux VM (inside a KasmVNC web desktop). Its audio is captured bit-exact and streamed to a small web page that also shows the current track, album art and playback controls. To the local network it's all one HTTPS site; no Spotify traffic ever crosses it.

```
 phone / laptop browser                         VM
 ┌──────────────────────┐    HTTPS     ┌──────────────────────────────────────────────┐
 │ tab 1: web desktop    │◄────────────►│ Caddy ─► KasmVNC desktop ─► Spotify app      │
 │ tab 2: /audio/ page   │◄────────────►│   │                            │ (PULSE)      │
 │  art, title, ⏮ ⏯ ⏭    │              │   ├─/audio/      static page   ▼              │
 └──────────────────────┘              │   ├─/audio/api/  spotify-control ◄─ MPRIS     │
                                        │   └─/audio/stream/ Icecast ◄─ ffmpeg ◄─ parec │
                                        │                   FLAC / Opus    "spotify" sink│
                                        └──────────────────────────────────────────────┘
```

| Piece | What it does |
|---|---|
| `pipewire/50-spotify-sink.conf` | Virtual output `spotify` at 44.1 kHz (Spotify's native rate) so nothing is resampled |
| `bin/spotify-stream` + `systemd/spotify-stream.service` | Captures the sink at 24-bit and pushes two Icecast mounts: `/lossless.ogg` (FLAC) and `/opus.ogg` (Opus 256 kbps) |
| `bin/spotify-control` + `systemd/spotify-control.service` | Python (stdlib only) API on `127.0.0.1:8010`: now playing, play/pause/next/previous, seek, album-art proxy, lyrics lookup (LRCLIB). Talks to Spotify over MPRIS with `busctl` |
| `web/index.html` + `web/lowlat.js` | The listening page (see below) and its low-latency audio player |
| `caddy/audio.caddy` | Routes `/audio/`, `/audio/api/*`, `/audio/stream/*` behind HTTP basic auth, and answers `/favicon.ico` |
| `fail2ban/` | Optional jail that bans wrong-password attempts (not a browser's normal password-less first request) |

Resource use beyond Spotify itself: ~80 MB RAM, ~1% of one CPU core. Bandwidth: ~1–1.5 Mbps lossless, ~0.3 Mbps Opus.

## The listening page

<table>
<tr>
<td align="center"><img src="docs/screenshots/player.webp" width="200" alt="Player with the visualizer bars over the album art"><br><sub>Player, visualizer bars on</sub></td>
<td align="center"><img src="docs/screenshots/fs-ring.webp" width="200" alt="Full-screen visualizer, Ring style"><br><sub>Full screen: <b>Ring</b></sub></td>
<td align="center"><img src="docs/screenshots/fs-vinyl.webp" width="200" alt="Full-screen visualizer, Vinyl style"><br><sub>Full screen: <b>Vinyl</b></sub></td>
<td align="center"><img src="docs/screenshots/fs-cover.webp" width="200" alt="Full-screen visualizer, Cover style"><br><sub>Full screen: <b>Cover</b></sub></td>
</tr>
<tr>
<td align="center"><img src="docs/screenshots/fs-waves.webp" width="200" alt="Full-screen visualizer, Waves style"><br><sub>Full screen: <b>Waves</b></sub></td>
<td align="center"><img src="docs/screenshots/fs-pulse.webp" width="200" alt="Full-screen visualizer, Pulse style"><br><sub>Full screen: <b>Pulse</b></sub></td>
<td align="center"><img src="docs/screenshots/orb.webp" width="200" alt="AI orb shown when a track has no cover art"><br><sub>AI orb (no cover art, e.g. AI DJ)</sub></td>
<td align="center"><img src="docs/screenshots/fs-orb.webp" width="200" alt="AI orb in the full-screen visualizer"><br><sub>AI orb in full screen</sub></td>
</tr>
</table>

<sub>Screenshots use a made-up demo track and cover; the animations are from live audio.</sub>

- Spotify-style now-playing screen: album art, background tinted from the art's colours, scrolling long titles.
- Controls: play/pause, previous/next, ±10 s, a draggable seek bar, local volume (desktop), LOSSLESS / OPUS 256 toggle, and a lyrics toggle (🎤).
- **Visualizer** (bars button, bottom bar, or `V`): frequency bars over the bottom of the album art. Drawn entirely in the browser from the audio it is already playing (Web Audio `AnalyserNode`), so it costs the VM nothing; it stops drawing when paused, switched off or the tab is hidden.
- **Full-screen visualizer** (hold the bars button, or `Shift+V`; back button or `Esc` closes): album art inside a circular spectrum drawn in the cover's own colours (up to three main hues picked from the art, so a grey cover gets near-white animations), an oscilloscope of the waveform, and **song info**: tempo (BPM), key (e.g. A minor; hover for the relative key), energy and mood, estimated in the browser from the audio itself (beat tracking on an onset envelope from an AudioWorklet, and a note profile matched against major/minor key profiles; settles 10–15 s into each song). Tap the readouts (or `I`) to switch to live peak / RMS level, dominant frequency and musical note. Six art styles (chip at top right, tap the art, or `S`): **Ring** (spectrum around circular art), **Vinyl** (picture-disc record spinning at 33⅓ rpm with the art printed across it, glowing grooves, tonearm that lifts when paused), **Cover** (square art with a pulsing colour glow over a mirrored equalizer), **Stage** (the cover in the middle, with the waveform line running across the whole screen behind it instead of the bottom strip), **Waves** (layered colour waves over a blurred-art backdrop), **Pulse** (beat-triggered ripples and dancing dots).
- Synced lyrics: the 🎤 toggle swaps the album art for the song's lyrics, karaoke style. The line you're hearing lights up and stays in view (it follows the stream delay, so it matches what you hear, not Spotify). Tap a line to jump there. If they run a little ahead of or behind the singing on your device (Bluetooth headphones add delay the browser can't always see), nudge them with the − / + timing pill; it's remembered per device. The full-screen visualizer has the same 🎤 toggle: on wide screens the lyrics sit to the right of the visual, on phones they take its place. Lyrics come from [LRCLIB](https://lrclib.net), a free open lyrics database, fetched through the VM, so the page only talks to your server. If a song only has plain lyrics they're shown unsynced; if it has none, you get a Google search link.
- Image themes: add your own pictures as extra full-screen styles. They live only on the server (in `/srv/audio/themes/`, not in this repo), so you can use any art you like for yourself. Put the image there plus a `themes.json`:
  ```json
  [{"name": "My theme", "img": "my-picture.jpg", "color": "#38f2d0",
    "pos": [0.7, 0.5], "orb": [0.34, 0.32, 0.1]}]
  ```
  `color` tints the spectrum bars, rays and waveform; `pos` picks which part of the picture stays in view when it's cropped (0–1, x/y); `orb` (optional) is a spot in the picture (x, y, radius as fractions of its width/height) that glows and throws rays with the music. Wide screens get the picture full-bleed; phones get the whole picture over a blurred copy of itself. Each theme shows up in the style chip after the built-in ones.
- Keyboard: `Space` play/pause, `←`/`→` ±10 s, `Shift+←`/`Shift+→` previous/next, `L` lyrics on/off, `I` song info / levels (full screen), `V` visualizer, `Shift+V` full-screen visualizer.
- **Double-tap the album art** (main screen or full-screen visualizer): left third = previous, middle = play/pause, right third = next, with a brief icon to confirm. A single tap in the full-screen visualizer still changes the style.
- **Mouse wheel over the album art** (main screen or full-screen visualizer) changes the volume, 5% per notch, with a small readout over the art. Elsewhere the page scrolls normally.
- Phone lock screen and notification: art, title and controls (Media Session).
- **Picture-in-picture** (button at top left):
  - Chrome/Edge desktop: a floating mini player with working buttons (Document Picture-in-Picture).
  - Android Chrome and Safari: a floating window with art, title and progress; its play/next/previous buttons control Spotify.
  - Firefox has no picture-in-picture API for pages, so the button is disabled there.
- **Low latency (~0.3 s from Spotify to your speaker)**: `lowlat.js` fetches the Ogg stream itself, decodes it with WebCodecs (FLAC stays bit-exact) and plays it through Web Audio with a small self-adjusting buffer, dropping any backlog (e.g. Icecast's connect burst). Browsers without WebCodecs FLAC/Opus, or the LOW LATENCY chip switched off, fall back to a plain `<audio>` element (1–3 s, browser-dependent).
- **No cover art** (AI DJ talking, local files): an animated AI orb takes its place on the page, in the full-screen visualizer, in picture-in-picture and on the lock screen; its core pulses with the audio.
- Title, art and progress are delayed by the measured latency so they change when you hear the change.

Not possible over MPRIS: shuffle/repeat (Spotify ignores them), liking songs, and the queue.

## Requirements

- Ubuntu VM (tested on 26.04) with a browser-accessible desktop (KasmVNC) and PipeWire (`pipewire-pulse`, `wireplumber`).
- Caddy serving the desktop over HTTPS on a hostname (e.g. a free `<ip-with-dashes>.sslip.io` name).
- `sudo`, and user lingering enabled (`sudo loginctl enable-linger "$USER"`) so user services run without a login.
- Spotify Premium (for Lossless / Very High quality).

## Setup

Run from the repo root as the desktop user (not root).

### 1. Packages

```bash
echo "icecast2 icecast2/icecast-setup boolean false" | sudo debconf-set-selections
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y icecast2 ffmpeg pulseaudio-utils
sudo snap install spotify
```

### 2. Spotify audio output (44.1 kHz)

```bash
mkdir -p ~/.config/pipewire/pipewire.conf.d
cp pipewire/50-spotify-sink.conf ~/.config/pipewire/pipewire.conf.d/
systemctl --user restart pipewire pipewire-pulse wireplumber
pactl list short sinks | grep spotify      # -> "spotify ... 44100Hz"
```

To apply without restarting PipeWire (keeps other running audio intact):

```bash
pw-metadata -n settings 0 clock.allowed-rates "[ 44100 48000 ]"
pactl load-module module-null-sink sink_name=spotify rate=44100 channels=2 sink_properties=device.description=Spotify-stream
```

### 3. Icecast (localhost only)

```bash
SRC=$(openssl rand -hex 16)
sudo cp /etc/icecast2/icecast.xml /etc/icecast2/icecast.xml.orig
sudo sed -i \
  -e "s|<source-password>[^<]*<|<source-password>$SRC<|" \
  -e "s|<relay-password>[^<]*<|<relay-password>$(openssl rand -hex 16)<|" \
  -e "s|<admin-password>[^<]*<|<admin-password>$(openssl rand -hex 16)<|" \
  -e "s|<port>8000</port>|<port>8000</port>\n            <bind-address>127.0.0.1</bind-address>|" \
  -e "s|<burst-size>[^<]*<|<burst-size>131072<|" \
  /etc/icecast2/icecast.xml
sudo systemctl enable --now icecast2 && sudo systemctl restart icecast2
mkdir -p ~/.config/spotify-stream && (umask 077; echo "SOURCE_PASS=$SRC" > ~/.config/spotify-stream/env)
```

### 4. Stream + control services

```bash
mkdir -p ~/.local/bin ~/.config/systemd/user
install -m 755 bin/spotify-stream bin/spotify-control ~/.local/bin/
cp systemd/*.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now spotify-stream spotify-control
curl -s http://127.0.0.1:8000/status-json.xsl | grep -o '"listenurl":"[^"]*"'   # both mounts listed
```

### 5. Web page + Caddy

```bash
sudo mkdir -p /srv/audio && sudo install -m 644 web/index.html /srv/audio/
PASS=$(openssl rand -base64 12 | tr -d '/+=' | head -c 14); echo "listen password: $PASS"
caddy hash-password --plaintext "$PASS"     # paste into caddy/audio.caddy in place of <BCRYPT_HASH>; pick any <USER>
```

Add `caddy/audio.caddy` to the site block in `/etc/caddy/Caddyfile`, **before** the desktop proxy, and wrap the desktop proxy in its own `handle { ... }` so the two don't overlap:

```caddyfile
your-host.example {
	# ...existing log/header directives...
	<contents of caddy/audio.caddy>
	handle {
		reverse_proxy https://127.0.0.1:8444 {   # KasmVNC
			transport http {
				tls_insecure_skip_verify
			}
		}
	}
}
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl restart caddy && systemctl is-active caddy
```

> Keep the stream under `/audio/`. Browsers only send saved basic-auth credentials automatically to the folder where you logged in, so a stream outside `/audio/` gets a 401 on the first press of play (the page then plays nothing until reloaded). If the desktop has its own login on the same host, the browser can also send the wrong password across, which is why the favicon is answered without auth.
>
> Caddy 2.6 calls the directive `basicauth`; 2.8+ renamed it `basic_auth`. Prefer `restart` over `reload`: Caddy 2.6.2 crashed on `reload` while a stream was open, taking the desktop down with it.

### 5b. fail2ban (optional)

```bash
sudo cp fail2ban/caddy-auth.conf /etc/fail2ban/filter.d/
sudo cp fail2ban/caddy-auth.local /etc/fail2ban/jail.d/     # edit logpath first
sudo fail2ban-client reload && sudo fail2ban-client status caddy-auth
```

The filter only matches 401 responses to requests that sent an `Authorization` header, i.e. a wrong password. Caddy logs that header (redacted) when present.

### 6. Spotify

1. In the web desktop, launch Spotify and sign in.
2. **Settings → Audio quality:** Streaming quality **Lossless** (or Very high), **Normalize volume off**, Spotify volume 100%.
3. Route Spotify into the `spotify` sink once, while it plays (WirePlumber remembers it afterwards):

```bash
id=$(pactl -f json list sink-inputs | python3 -c 'import json,sys;print(next(s["index"] for s in json.load(sys.stdin) if s["properties"].get("application.name")=="Spotify"))')
pactl move-sink-input "$id" spotify
```

(`PULSE_SINK=spotify` on the launcher is ignored by the snap, so this one-time move is what makes it stick.)

### 7. Use it

- Tab 1: `https://<host>/` — the desktop, to browse and pick music.
- Tab 2: `https://<host>/audio/` — log in with the listen password, press ⏯.

Audio is 2–5 s behind the controls; the page delays the title/art change to match what you hear.

## Latency

Measured end to end (beep into the sink → detected in headless Chromium, median of 6, local network):

| Player | FLAC | Opus 256 |
|---|---|---|
| `<audio>` element | 0.2–3.6 s (varies run to run) | ~2.0 s |
| `lowlat.js` | **0.26 s** | **0.26 s** |

Where the old delay came from: Chrome buffers live `<audio>` streams by its own rules, Icecast's connect burst is played through (128 KB ≈ 4 s of Opus), ffmpeg's default 1 s Ogg pages, and the page trusting `audio.buffered` (Chrome reports Ogg granule time there, so the computed lag was nonsense and capped at 10 s). The server side is now ~0.1 s: `parec --latency-msec=20`, FLAC `-frame_size 1152`, Opus `-frame_duration 10`, Ogg `-page_duration 20000`.

## Verifying it's lossless

Play 24-bit noise into the sink, record the FLAC mount, and look for the source samples bit-for-bit:

```bash
ffmpeg -y -f lavfi -i "anoisesrc=d=6:c=pink:a=0.3:r=44100,aformat=channel_layouts=stereo" -c:a pcm_s24le test.wav
(curl -s -m 14 http://127.0.0.1:8000/lossless.ogg -o rec.ogg) & sleep 3; paplay -d spotify test.wav; wait
ffmpeg -y -i rec.ogg -f s32le rec.raw; ffmpeg -y -i test.wav -f s32le src.raw
python3 -c "s=open('src.raw','rb').read();r=open('rec.raw','rb').read();print('bit-exact' if s[8000:9024] in r else 'MISMATCH')"
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| Page plays but silence | Spotify is on another sink: `pactl list sink-inputs` → `pactl move-sink-input <id> spotify` |
| "Spotify is not running" on the page | Start Spotify in the desktop; check `busctl --user list \| grep mpris` |
| Desktop and page both down after a Caddy change | `sudo systemctl restart caddy` (see note in step 5) |
| Lossless stutters on weak Wi-Fi | Pick Opus 256 kbps under "Audio quality" on the page |
| Browser can't play Ogg FLAC (Safari) | The page switches to Opus automatically |
| Banned by fail2ban after normal use | Use `fail2ban/`: it only counts 401s that carried a password. Unban: `sudo fail2ban-client set caddy-auth unbanip <ip>` |
| First play does nothing until reload | Stream URL outside `/audio/` (see the note in step 5) |
| Services | `systemctl --user status spotify-stream spotify-control`, `journalctl --user -u spotify-stream` |
