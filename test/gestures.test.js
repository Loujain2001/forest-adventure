import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  readFaceSample, classifyMovements, createGestureTracker
} from '../src/gestures.js';

const profile = {
  neutral: { brow: 0, smileLeft: 0, smileRight: 0, pucker: 0, eyeLeft: 0, eyeRight: 0 },
  thresholds: { smile: 0.1, eyebrow: 0.1, lips: 0.1, eyeLeft: 0.2, eyeRight: 0.2 },
  gentle: []
};

const sample = (values = {}) => ({
  brow: 0, smileLeft: 0, smileRight: 0, pucker: 0, eyeLeft: 0, eyeRight: 0,
  ...values
});

test('no face -> null', () => {
  assert.equal(readFaceSample({ faceLandmarks: [], faceBlendshapes: [] }), null);
  assert.equal(readFaceSample({}), null);
});

test('reads blendshapes from a MediaPipe result', () => {
  const point = (x, y) => ({ x, y, z: 0 });
  const landmarks = [];
  landmarks[1] = point(0.5, 0.6);
  landmarks[33] = point(0.4, 0.4);
  landmarks[263] = point(0.6, 0.4);

  const raw = readFaceSample({
    faceLandmarks: [landmarks],
    faceBlendshapes: [{
      categories: [
        { categoryName: 'mouthSmileLeft', score: 0.7 },
        { categoryName: 'browOuterUpRight', score: 0.3 }
      ]
    }]
  });

  assert.equal(raw.smileLeft, 0.7);
  assert.equal(raw.brow, 0.3);
  assert.equal(raw.pucker, 0);
  assert.ok(Math.abs(raw.eyeDistance - 0.2) < 1e-9);
  assert.ok(Math.abs(raw.headPosition - 1) < 1e-9);
});

test('smile vs lips: the stronger one wins', () => {
  const smile = classifyMovements(sample({ smileLeft: 0.3, pucker: 0.12 }), profile);
  assert.ok(smile.smile && !smile.lips);

  const lips = classifyMovements(sample({ smileLeft: 0.12, pucker: 0.3 }), profile);
  assert.ok(lips.lips && !lips.smile);
});

test('eyebrows do not count together with a smile', () => {
  const both = classifyMovements(sample({ smileLeft: 0.3, brow: 0.3 }), profile);
  assert.ok(both.smile && !both.eyebrow);

  const brow = classifyMovements(sample({ brow: 0.3 }), profile);
  assert.ok(brow.eyebrow);
});

test('gentle mode accepts one closed eye', () => {
  const oneEye = sample({ eyeLeft: 0.5 });
  assert.ok(!classifyMovements(oneEye, profile).eyesClosed);
  assert.ok(classifyMovements(oneEye, { ...profile, gentle: ['eyes'] }).eyesClosed);
});

test('holding a movement triggers only once', () => {
  const tracker = createGestureTracker(['smile']);

  assert.equal(tracker.update('smile', true, 0), false);   // too short
  assert.equal(tracker.update('smile', true, 200), true);  // held long enough
  assert.equal(tracker.update('smile', true, 1000), false); // still held

  tracker.update('smile', false, 1100);
  tracker.update('smile', false, 1300); // released
  tracker.update('smile', true, 1400);
  assert.equal(tracker.update('smile', true, 1600), true); // new smile
});
