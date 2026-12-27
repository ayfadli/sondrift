/**
 * Plays the original and the cleaned-up audio together with the picture.
 *
 * Both sounds always run, one of them muted, so switching between them is instant. A clock on its own
 * keeps the time. It follows the sound that is heard, because a correction there would click, and
 * everything else follows the clock. A sound takes up to a third of a second to start, so clock and
 * picture wait for it.
 */

/** What can be compared: the recording as it was, and what became of it. */
export type Side = 'original' | 'result';

export interface Source {
  url: string;
  /** Seconds on the timeline at which this sound starts. */
  delay: number;
  duration: number;
  /** Only a section of the recording. It is played over and over. */
  part?: boolean;
}

/** The parts of an audio or video element that are used here. */
export type Media = Pick<
  HTMLMediaElement,
  'currentTime' | 'paused' | 'ended' | 'play' | 'pause' | 'playbackRate' | 'volume' | 'src'
>;

interface Voice {
  media: Media;
  source: Source | null;
  volume: number;
}

/** Seconds to wait for a sound that does not start, for example because its file is slow. */
const PATIENCE = 1;

export class Player {
  playing = false;
  heard: Side = 'original';
  /** Whether playback stays in the section that was made to try something out. */
  private looping = false;
  private length = 0;
  private position = 0;
  /** Time at which `position` was right. */
  private since = 0;
  /** While the sound is about to start: until when to wait for it. */
  private waiting: number | null = null;
  /** The time of the previous frame. */
  private last = 0;
  private picture: { media: Media; start: number } | null = null;
  private voices: Record<Side, Voice>;
  private listeners = new Set<() => void>();

  constructor(
    make: () => Media,
    private now: () => number = () => performance.now() / 1000,
  ) {
    const voice = (): Voice => ({ media: make(), source: null, volume: 1 });
    this.voices = { original: voice(), result: voice() };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  get time(): number {
    const runs = this.playing && this.waiting === null;
    const time = runs ? this.position + this.now() - this.since : this.position;
    return Math.min(this.length, Math.max(0, time));
  }

  get duration(): number {
    return this.length;
  }

  setLength(seconds: number): void {
    this.length = seconds;
    this.changed();
  }

  setSource(version: Side, source: Source | null): void {
    const voice = this.voices[version];
    if (voice.source?.url === source?.url) return;
    const { time } = this;
    voice.media.pause();
    voice.source = source;
    voice.media.src = source?.url ?? '';
    if (!source && this.heard === version) this.heard = 'original';
    if (!this.voices.result.source?.part) this.looping = false;
    if (this.playing && this.heard === version) this.move(time);
    else this.align(true);
    this.changed();
  }

  /** `start` is the time in the picture's own file at which the timeline starts. */
  setPicture(media: Media | null, start = 0): void {
    this.picture = media && { media, start };
    this.align(true);
  }

  setVolumes(volumes: Record<Side, number>): void {
    this.voices.original.volume = volumes.original;
    this.voices.result.volume = volumes.result;
    this.mix();
  }

  /** The section that is being tried, if there is one. */
  private get part(): Source | null {
    const { source } = this.voices.result;
    return source?.part ? source : null;
  }

  private inPart(time: number): boolean {
    const { part } = this;
    return part !== null && time >= part.delay && time < part.delay + part.duration;
  }

  listenTo(version: Side): void {
    if (!this.voices[version].source) return;
    this.heard = version;
    if (version === 'result' && this.part) {
      this.looping = true;
      if (!this.inPart(this.time)) this.move(this.part.delay);
    }
    this.mix();
    this.changed();
  }

  private mix(): void {
    for (const version of ['original', 'result'] as const) {
      const voice = this.voices[version];
      voice.media.volume = version === this.heard ? voice.volume : 0;
    }
  }

  play(): void {
    if (this.playing || !this.length) return;
    if (this.time >= this.length - 0.05) this.position = 0;
    this.playing = true;
    this.move(this.position);
    this.changed();
  }

  pause(): void {
    if (!this.playing) return;
    this.position = this.time;
    this.playing = false;
    this.waiting = null;
    this.align(true);
    this.changed();
  }

  toggle(): void {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(seconds: number): void {
    // Outside of the section there is only the original.
    if (this.part && !this.inPart(seconds)) {
      this.looping = false;
      this.heard = 'original';
    }
    this.move(seconds);
    this.changed();
  }

  private move(seconds: number): void {
    this.position = Math.min(this.length, Math.max(0, seconds));
    this.last = this.position;
    this.since = this.now();
    this.waiting = this.playing && this.sounds() ? this.now() + PATIENCE : null;
    this.align(true);
  }

  /** Whether there is something to be heard at the current position. */
  private sounds(): boolean {
    const { source } = this.voices[this.heard];
    const own = this.position - (source?.delay ?? 0);
    return source !== null && own >= 0 && own < source.duration - 0.1;
  }

  /** To be called for every frame while playing. */
  tick(): void {
    if (!this.playing) return;
    const { media, source } = this.voices[this.heard];
    if (this.waiting !== null) {
      const started = source && media.currentTime + source.delay > this.position + 0.005;
      if (!started && this.now() < this.waiting) return;
      this.waiting = null;
      this.since = this.now();
      if (started) this.position = media.currentTime + source.delay;
      this.align(false);
      return;
    }
    const { last, time } = this;
    this.last = time;
    // A track that begins later than the picture needs the same time to start.
    if (source && last < source.delay && time >= source.delay) return this.move(time);
    if (source && !media.paused && media.currentTime > 0) {
      const heard = media.currentTime + source.delay;
      const off = heard - this.time;
      // Small steps, so that the playhead does not jitter with the element's coarse time.
      if (Math.abs(off) < 0.25) this.position += off * 0.1;
      else if (heard < source.delay + source.duration - 0.1) {
        this.position = heard;
        this.since = this.now();
      }
    }
    const { part } = this;
    if (this.looping && part && this.time >= part.delay + part.duration) this.move(part.delay);
    else if (this.time >= this.length) this.pause();
    else this.align(false);
  }

  /** Brings all media to the clock's time. Without `exact`, small differences are left alone. */
  private align(exact: boolean): void {
    this.mix();
    const time = this.time;
    for (const version of ['original', 'result'] as const) {
      const { media, source } = this.voices[version];
      if (!source) continue;
      const own = time - source.delay;
      const inside = own >= 0 && own < source.duration;
      const off = Math.abs(media.currentTime - own);
      const leads = version === this.heard && !media.paused;
      if (exact ? off > 0.001 : off > 0.05 && !leads) {
        media.currentTime = Math.min(source.duration, Math.max(0, own));
      }
      this.run(media, inside);
    }
    if (this.picture) {
      const { media, start } = this.picture;
      const off = time + start - media.currentTime;
      if (exact || Math.abs(off) > 0.3) {
        if (Math.abs(off) > 0.001) media.currentTime = time + start;
        media.playbackRate = 1;
      } else {
        // A seek would freeze the picture for a moment; a slightly different speed is not seen.
        // Once it has begun, it goes on until there is hardly a difference left.
        const allowed = media.playbackRate === 1 ? 0.03 : 0.01;
        const rate = Math.abs(off) > allowed ? 1 + Math.sign(off) * 0.1 : 1;
        if (media.playbackRate !== rate) media.playbackRate = rate;
      }
      this.run(media, this.waiting === null);
    }
  }

  private run(media: Media, inside: boolean): void {
    if (this.playing && inside) {
      // Playing something that has ended would start it over.
      // Rejected when a pause or another file comes first, which is fine.
      if (media.paused && !media.ended) void media.play()?.catch(() => undefined);
    } else if (!media.paused) media.pause();
  }
}

/** Volumes at which both sound equally loud: the louder one is turned down. */
export function equalVolumes(
  original: number | null,
  cleaned: number | null,
): Record<Side, number> {
  if (original === null || cleaned === null) return { original: 1, result: 1 };
  const factor = 10 ** (-Math.abs(cleaned - original) / 20);
  return cleaned > original
    ? { original: 1, result: factor }
    : { original: factor, result: 1 };
}
