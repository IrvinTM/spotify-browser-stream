// Low-latency player for the Icecast Ogg (FLAC or Opus) streams.
//
// An <audio> element decides its own buffering for a live stream (1–3 s in Chrome, and it
// varies), and on connect Icecast first sends a burst of older audio that the element
// plays through. Here we fetch the stream ourselves, split Ogg pages into packets, decode
// them with WebCodecs and schedule the PCM with Web Audio, keeping only a small buffer and
// throwing away the oldest audio whenever more than that has piled up (e.g. the burst).
// FLAC decodes bit-exact; nothing is re-encoded.
class LowLatencyPlayer {
  static async supported() {
    if (typeof AudioDecoder === 'undefined' || typeof AudioContext === 'undefined' || !window.ReadableStream) return false;
    try {
      const [f, o] = await Promise.all([
        AudioDecoder.isConfigSupported({codec: 'flac', sampleRate: 44100, numberOfChannels: 2}),
        AudioDecoder.isConfigSupported({codec: 'opus', sampleRate: 48000, numberOfChannels: 2})]);
      return f.supported && o.supported;
    } catch (e) { return false; }
  }

  // output: 'destination' plays straight to the speakers; 'element' routes through an
  // <audio> element (via a MediaStream) so the page still counts as playing media for the
  // lock screen / notification controls on phones.
  constructor({output = 'element', onState = () => {}} = {}) {
    this.output = output; this.onState = onState;
    this.minTarget = 0.1; this.target = 0.15; this.maxTarget = 1.5; // seconds of audio kept ahead
    this.queue = []; this.nextTime = 0; this.underruns = 0; this.lastUnderrun = 0;
    this.ctx = null; this.gain = null; this.el = null; this.abort = null; this.decoder = null;
    this.running = false; this.volume = 1;
  }

  // Must be called from a click/tap (autoplay rules).
  async start(url) {
    this.stop();
    this.running = true; this.url = url;
    if (!this.ctx) {
      this.ctx = new AudioContext({latencyHint: 'interactive'});
      this.gain = this.ctx.createGain(); this.gain.gain.value = this.volume;
      if (this.output === 'element') {
        const dest = this.ctx.createMediaStreamDestination();
        this.gain.connect(dest);
        this.el = new Audio(); this.el.srcObject = dest.stream;
      } else this.gain.connect(this.ctx.destination);
    }
    await this.ctx.resume();
    if (this.el) this.el.play().catch(() => {});
    this.timer = setInterval(() => this.pump(), 25);
    this.fetchLoop();
  }

  stop() {
    this.running = false;
    if (this.abort) this.abort.abort();
    clearInterval(this.timer);
    if (this.decoder && this.decoder.state !== 'closed') try { this.decoder.close(); } catch (e) {}
    this.decoder = null; this.queue = []; this.nextTime = 0;
  }

  setVolume(v) { this.volume = v; if (this.gain) this.gain.gain.value = v; }

  // Seconds between audio entering the stream on the server and leaving the speakers here
  // (our buffer + device output; the server side adds ~0.15–0.25 s, counted by the caller).
  latency() {
    if (!this.ctx || !this.running) return 0;
    const ahead = Math.max(0, this.nextTime - this.ctx.currentTime);
    const queued = this.queue.reduce((s, b) => s + b.duration, 0);
    const out = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) + (this.el ? 0.03 : 0);
    return ahead + queued + out;
  }

  async fetchLoop() {
    while (this.running) {
      this.abort = new AbortController();
      try {
        const res = await fetch(this.url + (this.url.includes('?') ? '&' : '?') + 't=' + Date.now(),
                                {signal: this.abort.signal, cache: 'no-store'});
        if (!res.ok) throw new Error('HTTP ' + res.status);
        this.onState('connected');
        const ogg = new OggPackets(p => this.packet(p));
        const reader = res.body.getReader();
        for (;;) {
          const {value, done} = await reader.read();
          if (done) break;
          ogg.push(value);
        }
        throw new Error('stream ended');
      } catch (e) {
        if (!this.running) return;
        this.onState('reconnecting', e);
        if (this.decoder && this.decoder.state !== 'closed') try { this.decoder.close(); } catch (_) {}
        this.decoder = null;
        await new Promise(r => setTimeout(r, 1000));
      }
    }
  }

  packet(p) {
    // Header packets start a (possibly new, chained) logical stream: (re)configure.
    if (p[0] === 0x7f && p[1] === 0x46 && p[2] === 0x4c && p[3] === 0x41 && p[4] === 0x43) { // "\x7FFLAC"
      const si = p.subarray(9, 9 + 4 + 4 + 34);                  // "fLaC" + block header + STREAMINFO
      const rate = (si[8 + 10] << 12) | (si[8 + 11] << 4) | (si[8 + 12] >> 4);
      const ch = ((si[8 + 12] >> 1) & 7) + 1;
      return this.configure({codec: 'flac', sampleRate: rate, numberOfChannels: ch, description: si.slice()});
    }
    if (p.length >= 19 && String.fromCharCode(...p.subarray(0, 8)) === 'OpusHead') {
      return this.configure({codec: 'opus', sampleRate: 48000, numberOfChannels: p[9], description: p.slice()});
    }
    if (!this.decoder || this.decoder.state !== 'configured') return;
    if (this.codec === 'flac' && !(p[0] === 0xff && (p[1] & 0xfe) === 0xf8)) return; // metadata blocks
    if (this.codec === 'opus' && p.length >= 8 && String.fromCharCode(...p.subarray(0, 8)) === 'OpusTags') return;
    this.ts += 1;
    try { this.decoder.decode(new EncodedAudioChunk({type: 'key', timestamp: this.ts, data: p})); }
    catch (e) { this.onState('decode-error', e); }
  }

  configure(cfg) {
    if (this.decoder && this.decoder.state !== 'closed') try { this.decoder.close(); } catch (e) {}
    this.codec = cfg.codec; this.ts = 0;
    this.decoder = new AudioDecoder({
      output: d => this.decoded(d),
      error: e => this.onState('decode-error', e),
    });
    this.decoder.configure(cfg);
  }

  decoded(d) {
    const n = d.numberOfFrames, ch = d.numberOfChannels;
    const buf = this.ctx.createBuffer(ch, n, d.sampleRate);
    for (let c = 0; c < ch; c++) {
      const plane = new Float32Array(n);
      d.copyTo(plane, {planeIndex: c, format: 'f32-planar'});
      buf.copyToChannel(plane, c);
    }
    d.close();
    this.queue.push(buf);
    this.pump();
  }

  pump() {
    if (!this.running || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.nextTime && this.nextTime < now - 0.005) {          // ran dry: a gap was heard
      this.underruns++; this.lastUnderrun = now;
      this.target = Math.min(this.maxTarget, this.target + 0.1);
      this.nextTime = 0;
    } else if (now - this.lastUnderrun > 30 && this.target > this.minTarget) {
      this.target = Math.max(this.minTarget, this.target - 0.02); // smooth sailing: creep back down
      this.lastUnderrun = now;
    }
    // Too much waiting (Icecast's burst on connect, or a network hiccup that delivered a
    // backlog at once): drop the oldest so we stay close to live.
    const ahead = this.nextTime ? this.nextTime - now : 0;
    let queued = this.queue.reduce((s, b) => s + b.duration, 0);
    if (ahead + queued > this.target + 0.08)                     // a little slack, so we don't nibble constantly
      while (this.queue.length > 1 && ahead + queued > this.target) queued -= this.queue.shift().duration;
    if (!this.nextTime) {
      if (queued < this.target) return;                          // (re)start once enough is buffered
      this.nextTime = now + 0.02;
    }
    while (this.queue.length && this.nextTime - now < this.target) {
      const b = this.queue.shift(), src = this.ctx.createBufferSource();
      src.buffer = b; src.connect(this.gain); src.start(this.nextTime);
      this.nextTime += b.duration;
    }
  }
}

// Incremental Ogg page parser: push() bytes as they arrive, get whole packets back.
class OggPackets {
  constructor(onPacket) { this.onPacket = onPacket; this.buf = new Uint8Array(0); this.partial = []; }
  push(chunk) {
    const b = new Uint8Array(this.buf.length + chunk.length); b.set(this.buf); b.set(chunk, this.buf.length);
    let i = 0;
    for (;;) {
      // find "OggS"
      while (i + 4 <= b.length && !(b[i] === 0x4f && b[i + 1] === 0x67 && b[i + 2] === 0x67 && b[i + 3] === 0x53)) i++;
      if (i + 27 > b.length) break;
      const nseg = b[i + 26], hdr = 27 + nseg;
      if (i + hdr > b.length) break;
      let body = 0;
      for (let s = 0; s < nseg; s++) body += b[i + 27 + s];
      if (i + hdr + body > b.length) break;
      if (!(b[i + 5] & 1)) this.partial = [];                  // not a continuation: drop leftovers
      let off = i + hdr;
      for (let s = 0; s < nseg; s++) {
        const len = b[i + 27 + s];
        this.partial.push(b.subarray(off, off + len)); off += len;
        if (len < 255) {                                        // packet ends here
          const size = this.partial.reduce((n, x) => n + x.length, 0), p = new Uint8Array(size);
          let o = 0; for (const x of this.partial) { p.set(x, o); o += x.length; }
          this.partial = [];
          if (size) this.onPacket(p);
        }
      }
      this.partial = this.partial.map(x => x.slice());          // keep a packet continued on the next page
      i += hdr + body;
    }
    this.buf = b.slice(i);
  }
}
