// Turns the MediaPipe output into the four game movements.
// No DOM in here either, so it can be tested.

const GESTURE_ON_MS = 150;  // movement must be held this long to count
const GESTURE_OFF_MS = 140; // and released this long before it can count again

// A smile also moves the lips a bit (and the other way round), so one of
// them has to be clearly stronger (20%) before we decide which one it is.
const DOMINANCE = 1.2;

// Landmark indices from the MediaPipe face mesh
const LEFT_EYE_CORNER = 33;
const RIGHT_EYE_CORNER = 263;
const NOSE_TIP = 1;

// Reads the values we need from one MediaPipe result.
// Returns null if no face was found.
export function readFaceSample(result) {
  if (!result.faceLandmarks?.length || !result.faceBlendshapes?.length) {
    return null;
  }

  const landmarks = result.faceLandmarks[0];
  const scores = new Map(
    result.faceBlendshapes[0].categories.map(c => [c.categoryName, c.score])
  );
  const get = name => scores.get(name) ?? 0;

  const left = landmarks[LEFT_EYE_CORNER];
  const right = landmarks[RIGHT_EYE_CORNER];
  const nose = landmarks[NOSE_TIP];

  const eyeDistance = Math.max(
    0.001,
    Math.hypot(left.x - right.x, left.y - right.y)
  );

  return {
    brow: Math.max(
      get('browInnerUp'),
      get('browOuterUpLeft'),
      get('browOuterUpRight')
    ),
    smileLeft: get('mouthSmileLeft'),
    smileRight: get('mouthSmileRight'),
    pucker: get('mouthPucker'),
    eyeLeft: get('eyeBlinkLeft'),
    eyeRight: get('eyeBlinkRight'),
    eyeDistance,
    // divided by eye distance so it doesn't depend on how close you sit
    headPosition: (nose.y - (left.y + right.y) / 2) / eyeDistance
  };
}

// Compares a (smoothed) sample with the player's profile and decides
// which movements are being made right now.
export function classifyMovements(sample, profile) {
  const { neutral, thresholds: limit, gentle } = profile;
  const delta = field => Math.max(0, sample[field] - neutral[field]);

  const smile =
    Math.max(delta('smileLeft'), delta('smileRight')) / limit.smile;
  const lips = delta('pucker') / limit.lips;

  const leftClosed = delta('eyeLeft') >= limit.eyeLeft;
  const rightClosed = delta('eyeRight') >= limit.eyeRight;

  // Gentle mode: one eye is enough (e.g. for players who can't
  // close both eyes fully)
  const gentleEyes = gentle.includes('eyes');
  const eyesClosed = gentleEyes
    ? leftClosed || rightClosed
    : leftClosed && rightClosed;

  const isSmile =
    !eyesClosed && smile >= 1 && (lips < 1 || smile >= lips * DOMINANCE);

  const isLips =
    !eyesClosed && lips >= 1 && (smile < 1 || lips >= smile * DOMINANCE);

  // Eyebrows only count on their own, so a smile isn't also read as a jump
  const isBrow =
    !eyesClosed && !isSmile && !isLips && delta('brow') >= limit.eyebrow;

  return { smile: isSmile, eyebrow: isBrow, lips: isLips, eyesClosed, gentleEyes };
}

// Keeps track of whether a movement is currently "on" and reports true
// only once at the moment it starts. Holding a smile = one action,
// not one action per frame.
export function createGestureTracker(types) {
  const states = {};

  function reset() {
    for (const type of types) {
      states[type] = { active: false, onSince: null, offSince: null };
    }
  }

  function update(type, detected, now) {
    const state = states[type];

    if (detected) {
      state.offSince = null;
      state.onSince ??= now;

      if (!state.active && now - state.onSince >= GESTURE_ON_MS) {
        state.active = true;
        return true;
      }
      return false;
    }

    state.onSince = null;

    if (!state.active) {
      state.offSince = null;
      return false;
    }

    state.offSince ??= now;
    if (now - state.offSince >= GESTURE_OFF_MS) {
      state.active = false;
      state.offSince = null;
    }
    return false;
  }

  reset();
  return { update, reset };
}
