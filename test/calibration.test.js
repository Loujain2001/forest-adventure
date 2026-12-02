import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  percentile, measureNeutral, movementRange, isMeasurable, createProfile
} from '../src/calibration.js';

// a relaxed face with a little bit of jitter
function face(values = {}) {
  return {
    brow: 0.1, smileLeft: 0.05, smileRight: 0.05, pucker: 0.02,
    eyeLeft: 0.1, eyeRight: 0.1, eyeDistance: 0.2, headPosition: 0.5,
    ...values
  };
}

const relaxed = Array.from({ length: 20 }, (_, i) =>
  face({ smileLeft: 0.05 + (i % 2) * 0.005 })
);

test('percentile ignores single outliers', () => {
  const values = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.9];
  assert.equal(percentile(values, 0.8), 0.1);
  assert.equal(percentile([]), 0);
});

test('neutral face: average and noise', () => {
  const { neutral, noise } = measureNeutral(relaxed);
  assert.ok(Math.abs(neutral.smileLeft - 0.0525) < 1e-9);
  assert.ok(Math.abs(neutral.brow - 0.1) < 1e-9);
  assert.ok(noise.brow < 1e-9);
  assert.ok(noise.smileLeft > 0);
});

test('a clear smile is measurable, a tiny one is not', () => {
  const { neutral, noise } = measureNeutral(relaxed);

  const big = Array.from({ length: 20 }, () => face({ smileLeft: 0.5 }));
  const tiny = Array.from({ length: 20 }, () => face({ smileLeft: 0.06 }));

  const bigRange = movementRange('smile', big, neutral);
  const tinyRange = movementRange('smile', tiny, neutral);

  assert.ok(isMeasurable('smile', bigRange, noise));
  assert.ok(!isMeasurable('smile', tinyRange, noise));
});

test('eyes need both sides', () => {
  const { neutral, noise } = measureNeutral(relaxed);
  const oneEye = Array.from({ length: 20 }, () => face({ eyeLeft: 0.9 }));
  const range = movementRange('eyes', oneEye, neutral);

  assert.ok(range.left > 0.5);
  assert.equal(range.right, 0);
  assert.ok(!isMeasurable('eyes', range, noise));
});

test('profile thresholds stay inside their limits', () => {
  const { neutral, noise } = measureNeutral(relaxed);
  const profile = createProfile({
    neutral,
    noise,
    gentle: ['lips'],
    ranges: { smile: 10, eyebrow: 0, lips: 0, eyes: { left: 0.5, right: 0.5 } }
  });

  assert.equal(profile.thresholds.smile, 0.30);   // capped at max
  assert.equal(profile.thresholds.eyebrow, 0.03); // raised to min
  assert.ok(Math.abs(profile.thresholds.eyeLeft - 0.215) < 1e-9); // 0.5 * 0.43
  assert.deepEqual(profile.gentle, ['lips']);
});
