import { describe, expect, it } from 'vitest';
import { equalVolumes, Player, type Media } from './player';

/** A clock that only moves when told to, and media that run on it. */
class World {
  now = 0;
  media: FakeMedia[] = [];
  make = () => {
    const media = new FakeMedia();
    this.media.push(media);
    return media as unknown as Media;
  };
  /** Runs for a while, drawing a frame every 20 ms. */
  run(player: Player, seconds: number) {
    for (let i = 0; i < Math.round(seconds / 0.02); i++) {
      this.now += 0.02;
      for (const m of this.media) m.advance(0.02);
      player.tick();
    }
  }
}

class FakeMedia {
  currentTime = 0;
  paused = true;
  playbackRate = 1;
  volume = 1;
  src = '';
  /** Of the hardware's clock. */
  speed = 1;
  length = Infinity;
  get ended() {
    return this.currentTime >= this.length;
  }
  advance(seconds: number) {
    if (this.paused) return;
    this.currentTime = Math.min(this.length, this.currentTime + seconds * this.playbackRate * this.speed);
    if (this.ended) this.paused = true;
  }
  play() {
    if (this.ended) this.currentTime = 0;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

function setUp({ delay = 0, length = 10 } = {}) {
  const world = new World();
  const player = new Player(world.make, () => world.now);
  const [original, cleaned] = world.media as [FakeMedia, FakeMedia];
  const picture = new FakeMedia();
  world.media.push(picture);
  player.setLength(length);
  player.setSource('original', { url: 'a', delay, duration: length - delay });
  player.setSource('result', { url: 'b', delay, duration: length - delay });
  return { world, player, original, cleaned, picture };
}

describe('Player', () => {
  it('plays both sounds in step and lets only one be heard', () => {
    const { world, player, original, cleaned } = setUp();
    player.setVolumes({ original: 1, result: 0.5 });
    player.play();
    world.run(player, 2);
    expect(player.time).toBeCloseTo(2, 1);
    expect(original.currentTime).toBeCloseTo(cleaned.currentTime, 2);
    expect([original.volume, cleaned.volume]).toEqual([1, 0]);
    player.listenTo('result');
    expect([original.volume, cleaned.volume]).toEqual([0, 0.5]);
    expect([original.paused, cleaned.paused]).toEqual([false, false]);
  });

  it('starts a late track when its time comes', () => {
    const { world, player, original } = setUp({ delay: 1 });
    player.play();
    world.run(player, 0.9);
    expect(original.paused).toBe(true);
    world.run(player, 2.1);
    expect(original.paused).toBe(false);
    expect(original.currentTime + 1).toBeCloseTo(player.time, 1);
  });

  it('keeps the picture with the sound although their clocks differ', () => {
    const { world, player, original, picture } = setUp({ length: 600 });
    player.setPicture(picture as unknown as Media, 5);
    picture.speed = 0.999;
    player.play();
    world.run(player, 300);
    expect(Math.abs(picture.currentTime - 5 - original.currentTime)).toBeLessThan(0.035);
  });

  it('lets the picture wait until the sound has started, but not forever', () => {
    const { world, player, original, picture } = setUp();
    player.setPicture(picture as unknown as Media);
    original.speed = 0;
    player.play();
    world.run(player, 0.3);
    expect([player.time, picture.paused]).toEqual([0, true]);
    original.speed = 1;
    world.run(player, 0.5);
    expect(Math.abs(picture.currentTime - original.currentTime)).toBeLessThan(0.035);
    original.speed = 0;
    player.seek(4);
    world.run(player, 0.5);
    expect([player.time, picture.currentTime]).toEqual([4, 4]);
    world.run(player, 0.7);
    expect([picture.paused, picture.currentTime > 4]).toEqual([false, true]);
  });

  it('waits in the same way for a track that begins later than the picture', () => {
    const { world, player, original, picture } = setUp({ delay: 0.5 });
    player.setPicture(picture as unknown as Media);
    player.play();
    original.speed = 0;
    world.run(player, 0.8);
    expect(player.time).toBeCloseTo(0.5, 1);
    original.speed = 1;
    world.run(player, 1);
    expect(Math.abs(picture.currentTime - 0.5 - original.currentTime)).toBeLessThan(0.035);
  });

  it('brings the picture back within a second and a half if it falls behind', () => {
    const { world, player, original, picture } = setUp();
    player.setPicture(picture as unknown as Media);
    player.play();
    picture.speed = 0;
    world.run(player, 0.14);
    picture.speed = 1;
    world.run(player, 1.4);
    expect(Math.abs(picture.currentTime - original.currentTime)).toBeLessThan(0.035);
  });

  it('follows the sound that is heard after it stalled', () => {
    const { world, player, original, cleaned } = setUp();
    player.play();
    world.run(player, 1);
    original.speed = 0;
    world.run(player, 0.6);
    original.speed = 1;
    world.run(player, 1);
    expect(player.time).toBeCloseTo(original.currentTime, 1);
    expect(cleaned.currentTime).toBeCloseTo(original.currentTime, 1);
  });

  it('stops at the end and starts over from there', () => {
    const { world, player, original } = setUp({ length: 2 });
    player.play();
    world.run(player, 3);
    expect([player.playing, player.time, original.paused]).toEqual([false, 2, true]);
    player.play();
    expect(player.time).toBe(0);
  });

  it('does not start over when a sound ends a little before the clock', () => {
    const { world, player, original } = setUp({ length: 2 });
    original.length = 1.97;
    player.play();
    world.run(player, 1.98);
    expect(original.currentTime).toBe(1.97);
    expect(player.time).toBeGreaterThan(1.9);
    world.run(player, 0.1);
    expect([player.playing, player.time]).toEqual([false, 2]);
    player.seek(1);
    player.play();
    expect([original.currentTime, original.paused]).toEqual([1, false]);
  });

  it('seeks everything, playing or not, and never past the ends', () => {
    const { player, original, picture } = setUp({ delay: 1 });
    player.setPicture(picture as unknown as Media, 0.5);
    player.seek(4);
    expect([original.currentTime, picture.currentTime]).toEqual([3, 4.5]);
    player.seek(-3);
    expect(player.time).toBe(0);
    player.seek(99);
    expect(player.time).toBe(10);
  });

  it('plays a tried section over and over, and leaves it when one goes elsewhere', () => {
    const { world, player, original, cleaned } = setUp({ length: 60 });
    player.setSource('result', { url: 'trial', delay: 20, duration: 5, part: true });
    player.seek(3);
    player.listenTo('result');
    expect(player.time).toBeCloseTo(20, 6);
    player.play();
    world.run(player, 6);
    expect(player.time).toBeGreaterThan(20.5);
    expect(player.time).toBeLessThan(21.5);
    expect(cleaned.currentTime).toBeCloseTo(player.time - 20, 1);

    // Comparing with the original stays in the same section.
    player.listenTo('original');
    world.run(player, 5);
    expect(player.time).toBeLessThan(25);
    expect(original.currentTime).toBeCloseTo(player.time, 1);
    player.listenTo('result');
    player.seek(40);
    expect(player.heard).toBe('original');
    world.run(player, 2);
    expect(player.time).toBeCloseTo(42, 1);

    player.listenTo('result');
    expect(player.time).toBeCloseTo(20, 6);
    player.setSource('result', { url: 'whole', delay: 0, duration: 60 });
    world.run(player, 8);
    expect(player.time).toBeCloseTo(28, 1);
  });
});

describe('equalVolumes', () => {
  it('turns down the louder one', () => {
    expect(equalVolumes(-26, -16).result).toBeCloseTo(0.316, 3);
    expect(equalVolumes(-26, -16).original).toBe(1);
    expect(equalVolumes(-14, -20).original).toBeCloseTo(0.501, 3);
    expect(equalVolumes(null, -20)).toEqual({ original: 1, result: 1 });
  });
});
