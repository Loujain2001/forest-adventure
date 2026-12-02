// Face setup (calibration).
//
// Every face is different, so fixed thresholds don't work well. During the
// setup we record the relaxed face first, then each movement once, and build
// personal thresholds from that.
//
// Nothing in here touches the DOM, so it can be tested with `npm test`.

export const PREP_MS = 3000;    // countdown before each movement
export const MEASURE_MS = 2400; // how long we record a movement
export const DONE_MS = 850;     // short break before the next movement
export const MIN_SAMPLES = 8;   // fewer frames than this = camera was too slow

export const STEPS = [
  {
    type: 'neutral',
    icon: '😌',
    title: 'Relax your face',
    instruction: 'Look straight at the camera with a relaxed face.'
  },
  {
    type: 'smile',
    icon: '😊',
    title: 'Smile',
    instruction: 'Smile comfortably. You do not need to force it.'
  },
  {
    type: 'eyebrow',
    icon: '🤨',
    title: 'Raise your eyebrows',
    instruction: 'Gently lift your eyebrows.'
  },
  {
    type: 'eyes',
    icon: '😌',
    title: 'Close your eyes',
    instruction: 'Close your eyes gently, without squeezing.'
  },
  {
    type: 'lips',
    icon: '😘',
    title: 'Make a kiss face',
    instruction: 'Gently purse your lips as if giving a kiss.'
  }
];

const FIELDS = [
  'brow', 'smileLeft', 'smileRight', 'pucker',
  'eyeLeft', 'eyeRight', 'eyeDistance', 'headPosition'
];

// A movement only counts if it is clearly bigger than the normal jitter
// of the relaxed face (here: at least 2.2x the jitter).
const NOISE_FACTOR = 2.2;

// The game threshold is set at 43% of what the player reached in the setup,
// so they don't have to repeat the full movement every time.
const RANGE_FACTOR = 0.43;

export function average(samples, field) {
  return samples.reduce((sum, s) => sum + s[field], 0) / samples.length;
}

// I use a percentile instead of the max so that one bad frame
// from MediaPipe can't mess up the result.
export function percentile(values, fraction = 0.8) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)] ?? 0;
}

// Relaxed face: average value of every field + how much it jitters.
export function measureNeutral(samples) {
  const neutral = Object.fromEntries(
    FIELDS.map(f => [f, average(samples, f)])
  );

  const noise = Object.fromEntries(
    FIELDS.map(f => [
      f,
      percentile(samples.map(s => Math.abs(s[f] - neutral[f])), 0.9)
    ])
  );

  return { neutral, noise };
}

// How far the player got away from their relaxed face for one movement.
export function movementRange(type, samples, neutral) {
  const rise = field =>
    percentile(samples.map(s => Math.max(0, s[field] - neutral[field])));

  switch (type) {
    case 'smile':
      return Math.max(rise('smileLeft'), rise('smileRight'));
    case 'eyebrow':
      return rise('brow');
    case 'lips':
      return rise('pucker');
    case 'eyes':
      return { left: rise('eyeLeft'), right: rise('eyeRight') };
    default:
      return 0;
  }
}

// Was the movement big enough to be told apart from noise?
export function isMeasurable(type, value, noise) {
  const clear = (rise, jitter, minimum) =>
    rise >= Math.max(minimum, jitter * NOISE_FACTOR);

  switch (type) {
    case 'eyes':
      return (
        clear(value.left, noise.eyeLeft, 0.055) &&
        clear(value.right, noise.eyeRight, 0.055)
      );
    case 'smile':
      return clear(value, Math.max(noise.smileLeft, noise.smileRight), 0.03);
    case 'eyebrow':
      return clear(value, noise.brow, 0.03);
    default:
      return clear(value, noise.pucker, 0.03);
  }
}

// Turns the setup results into the thresholds the game uses.
// min/max keep the values in a sensible range even if the setup went badly.
export function createProfile({ neutral, noise, ranges, gentle }) {
  const limit = (range, jitter, min, max) =>
    Math.min(max, Math.max(min, range * RANGE_FACTOR, jitter * NOISE_FACTOR));

  return {
    neutral,
    gentle: [...gentle],
    thresholds: {
      smile: limit(
        ranges.smile,
        Math.max(noise.smileLeft, noise.smileRight),
        0.025, 0.30
      ),
      eyebrow: limit(ranges.eyebrow, noise.brow, 0.03, 0.30),
      lips: limit(ranges.lips, noise.pucker, 0.025, 0.30),
      eyeLeft: limit(ranges.eyes.left, noise.eyeLeft, 0.05, 0.60),
      eyeRight: limit(ranges.eyes.right, noise.eyeRight, 0.05, 0.60)
    }
  };
}
