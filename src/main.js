// Connects the camera (MediaPipe face tracking) with the game.
//
// Flow: start camera -> face setup (calibration.js) -> every frame:
// read face -> detect movement (gestures.js) -> trigger action in game.js

import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import {
  startGame, setGameRunning, getExerciseState,
  pauseGame, resumeGame,
  jumpCharacter, collectStar, activateShield, blowWind
} from './game.js';
import {
  STEPS, PREP_MS, MEASURE_MS, DONE_MS, MIN_SAMPLES,
  measureNeutral, movementRange, isMeasurable, createProfile
} from './calibration.js';
import {
  readFaceSample, classifyMovements, createGestureTracker
} from './gestures.js';

// Same version as in package.json. Don't use @latest here, a new release
// could break the game without any change on my side.
const MEDIAPIPE_WASM =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm';
const FACE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

// Timings (ms)
const TRACKING_GRACE_MS = 1800;     // face can be gone this long before we pause
const VIDEO_STALL_MS = 1000;        // no new video frame -> treat as face lost
const AUTO_RESUME_STABLE_MS = 450;  // face must be back this long to auto-resume
const RESUME_BLOCK_MS = 650;        // ignore movements right after a resume
const EYE_HOLD_MS = 600;
const GENTLE_EYE_HOLD_MS = 850;
const ACTION_COOLDOWN_MS = 500;     // prevents double actions

// 0 = no smoothing, 1 = very slow. 0.42 removes most of the flicker
// without making the game feel laggy.
const SMOOTHING = 0.42;

const el = id => document.getElementById(id);

const video = el('webcam');
const startButton = el('startButton');
const calibrateButton = el('calibrateButton');
const status = el('status');
const feedbackBox = el('movementResult');

const pauseButton = el('pauseButton');
const pauseOverlay = el('pauseOverlay');
const pauseTitle = el('pauseTitle');
const pauseDescription = el('pauseDescription');
const resumeButton = el('resumeButton');

const wizard = el('calibrationWizard');
const wizardStep = el('calibrationStep');
const wizardTitle = el('calibrationTitle');
const wizardIcon = el('calibrationIcon');
const wizardInstruction = el('calibrationInstruction');
const wizardFill = el('calibrationProgressFill');
const wizardTimer = el('calibrationTimer');
const wizardPhase = el('calibrationPhase');
const wizardNote = el('calibrationNote');
const retryButton = el('calibrationRetry');
const gentleButton = el('calibrationGentle');
const cancelButton = el('calibrationCancel');
const calibrationSummary = el('calibrationSummary');

startGame(el('gameCanvas'));

if (import.meta.env.DEV) {
  el('keyboardTip').hidden = false;
}

// ---------- State ----------

let landmarker = null;
let lastVideoTime = -1;
let lastVideoFrameAt = 0;
let trackingRecoveredAt = null;

let latest = null;      // last raw sample
let filtered = null;    // smoothed sample (only used in the game, not in the setup)
let profile = null;     // result of the face setup
let calibration = null; // only set while the setup is running

let faceVisible = false;
let lastFaceSeenAt = 0;

let lastAcceptedAt = -Infinity;
let blockInputUntil = 0;

let feedback = '';
let feedbackUntil = 0;

// Eye exercise: eyes have to be open first, then closed and held
let activeExerciseKey = '';
let eyesSince = null;
let eyesUsed = false;
let eyesOpenFirst = false;

const gestures = createGestureTracker(['smile', 'eyebrow', 'lips']);

function resetGestures() {
  gestures.reset();
  eyesSince = null;
  eyesUsed = false;
  eyesOpenFirst = false;
  activeExerciseKey = '';
}

function notify(message) {
  feedback = message;
  feedbackUntil = performance.now() + 1200;
}

function smoothSample(raw) {
  if (!filtered) {
    filtered = { ...raw };
  } else {
    for (const field of Object.keys(raw)) {
      filtered[field] += (raw[field] - filtered[field]) * SMOOTHING;
    }
  }
  return filtered;
}

// After any pause: start fresh so an old movement doesn't trigger an action
function afterResume(now, message) {
  resetGestures();
  filtered = null;
  blockInputUntil = now + RESUME_BLOCK_MS;
  if (message) feedbackBox.textContent = message;
}

// ---------- Pause ----------

function updatePauseUI() {
  const state = getExerciseState();
  const inGame =
    Boolean(profile) &&
    !calibration &&
    state.phase !== 'intro' &&
    !state.levelComplete;

  pauseButton.hidden = !inGame;
  pauseButton.disabled = !inGame || state.paused || !faceVisible;
  pauseOverlay.hidden = !state.paused;

  if (!state.paused) {
    resumeButton.hidden = false;
    return;
  }

  const trackingPause = state.pauseReason === 'tracking';

  if (trackingPause) {
    pauseTitle.textContent = 'Camera Paused';
    pauseDescription.textContent = faceVisible
      ? 'Face detected! The adventure will continue automatically.'
      : 'Move back into camera view. The adventure will continue automatically.';
  } else {
    pauseTitle.textContent = 'Adventure Paused';
    pauseDescription.textContent = faceVisible
      ? 'Take your time. Continue when you feel ready.'
      : 'Look at the camera again, then press Continue.';
  }

  // camera pauses continue by themselves, so no button needed
  resumeButton.hidden = trackingPause;
  resumeButton.disabled = !faceVisible || !profile || Boolean(calibration);
}

function manualPause() {
  if (!profile || calibration) return;

  if (pauseGame('manual')) {
    resetGestures();
    feedbackBox.textContent = 'Adventure paused. Take a break.';
  }
  updatePauseUI();
}

function manualResume() {
  if (!faceVisible || !profile || calibration) return;

  if (resumeGame()) {
    afterResume(performance.now(), 'Welcome back! Watch the next challenge.');
  }
  updatePauseUI();
}

// Face lost: stop the game right away, but only show the pause screen
// after a short grace period (on phones the face gets lost quite often
// for a split second).
function handleTrackingLoss(now) {
  const justLostFace = faceVisible;

  faceVisible = false;
  latest = null;
  filtered = null;
  trackingRecoveredAt = null;
  calibrateButton.disabled = true;

  if (justLostFace) {
    resetGestures();
    blockInputUntil = now + RESUME_BLOCK_MS;
  }

  setGameRunning(false);

  if (profile && !calibration && now - lastFaceSeenAt >= TRACKING_GRACE_MS) {
    pauseGame('tracking');
  }

  // During the setup: restart the current step once the face is back
  if (
    calibration &&
    calibration.mode !== 'review' &&
    !calibration.awaitingFace
  ) {
    calibration.mode = 'prep';
    calibration.startedAt = now;
    calibration.samples = [];
    calibration.awaitingFace = true;
    displayCalibration();
  }

  if (!calibration) {
    feedbackBox.textContent =
      'Looking for your face. The game will continue automatically.';
  }

  updatePauseUI();
}

// Face is back. Only camera pauses continue automatically,
// a manual pause always needs the Continue button.
function recoverTracking(now, wasMissing) {
  const state = getExerciseState();

  if (wasMissing) {
    afterResume(now);
    trackingRecoveredAt = now;
  }

  if (!state.paused || state.pauseReason !== 'tracking') {
    trackingRecoveredAt = null;
    return;
  }

  trackingRecoveredAt ??= now;

  if (now - trackingRecoveredAt >= AUTO_RESUME_STABLE_MS) {
    if (resumeGame()) {
      afterResume(now, 'Welcome back! Your adventure continues.');
    }
    trackingRecoveredAt = null;
  }
}

// ---------- Face setup ----------

function displayCalibration() {
  if (!calibration) return;

  const step = STEPS[calibration.step];
  const elapsed = performance.now() - calibration.startedAt;
  const isReview = calibration.mode === 'review';

  wizard.hidden = false;
  wizardStep.textContent = `Movement ${calibration.step + 1} of ${STEPS.length}`;
  wizardTitle.textContent = step.title;
  wizardIcon.textContent = step.icon;
  wizardInstruction.textContent = step.instruction;

  retryButton.hidden = !isReview;
  gentleButton.hidden = !isReview || step.type === 'neutral';

  // progress of the current step: 35% countdown, 65% measuring
  let progress = 0;

  switch (calibration.mode) {
    case 'review':
      wizardTimer.textContent = '?';
      wizardPhase.textContent = 'Try that movement again';
      wizardNote.textContent = step.type === 'neutral'
        ? 'Keep your face in the camera and tap Try Again.'
        : 'This movement was difficult to detect. Try Again, or Continue Anyway with less reliable recognition.';
      break;

    case 'prep':
      wizardTimer.textContent = String(
        Math.max(1, Math.ceil((PREP_MS - elapsed) / 1000))
      );
      wizardPhase.textContent = 'Get ready — wait for GO!';
      wizardNote.textContent = 'When GO appears, do the movement shown above.';
      progress = Math.min(1, elapsed / PREP_MS) * 0.35;
      break;

    case 'measure':
      wizardTimer.textContent = 'GO!';
      wizardPhase.textContent = 'Hold gently for 2 seconds';
      wizardNote.textContent = 'Keep your face visible. Do not strain.';
      progress = 0.35 + Math.min(1, elapsed / MEASURE_MS) * 0.65;
      break;

    case 'done':
      wizardTimer.textContent = '✓';
      wizardPhase.textContent = 'Great! Movement saved';
      wizardNote.textContent = 'Relax your face. The next movement is coming.';
      progress = 1;
      break;
  }

  wizardFill.style.width =
    `${((calibration.step + progress) / STEPS.length) * 100}%`;
}

function beginCalibration() {
  if (!latest || !landmarker || getExerciseState().paused) return;

  setGameRunning(false);
  resetGestures();
  filtered = null;

  calibration = {
    step: 0,
    mode: 'prep',
    startedAt: performance.now(),
    samples: [],
    neutral: null,
    noise: {},
    ranges: {},
    gentle: [],
    awaitingFace: false
  };

  calibrateButton.disabled = true;
  calibrationSummary.hidden = true;
  feedbackBox.textContent =
    'Face setup started. Just follow each simple instruction.';

  displayCalibration();
}

function retryStep() {
  if (!calibration) return;

  calibration.mode = 'prep';
  calibration.startedAt = performance.now();
  calibration.samples = [];
  displayCalibration();
}

function nextCalibrationStep() {
  calibration.step++;

  if (calibration.step < STEPS.length) {
    retryStep();
    return;
  }

  // all steps done
  profile = createProfile(calibration);
  calibration = null;

  wizard.hidden = true;
  calibrationSummary.hidden = false;
  calibrationSummary.textContent = profile.gentle.length > 0
    ? '✓ Setup finished! Some movements could not be measured clearly; recognition may be less accurate.'
    : '✓ Face setup complete! Your game is ready.';

  calibrateButton.textContent = 'Set Up Again';
  calibrateButton.disabled = false;

  resetGestures();
  filtered = null;
  blockInputUntil = performance.now() + 600;

  setGameRunning(true);
  updatePauseUI();

  feedbackBox.textContent =
    'Great! Watch the next object and enjoy your adventure!';
}

// "Continue Anyway": skip a movement we couldn't measure and use the
// minimum thresholds for it instead
function useGentleSetting() {
  if (!calibration || calibration.mode !== 'review') return;

  const type = STEPS[calibration.step].type;
  calibration.gentle.push(type);

  if (type === 'eyes') {
    calibration.ranges.eyes ??= { left: 0, right: 0 };
  } else {
    calibration.ranges[type] ??= 0;
  }

  nextCalibrationStep();
}

// Called every frame while the setup is running.
// Uses the raw values on purpose, smoothing would hide part of the movement.
function updateCalibration(sample) {
  if (!calibration) return;

  const now = performance.now();
  const elapsed = now - calibration.startedAt;

  if (calibration.mode === 'review') {
    displayCalibration();
    return;
  }

  if (calibration.mode === 'done') {
    if (elapsed >= DONE_MS) nextCalibrationStep();
    else displayCalibration();
    return;
  }

  if (calibration.mode === 'prep') {
    if (elapsed >= PREP_MS) {
      calibration.mode = 'measure';
      calibration.startedAt = now;
      calibration.samples = [];
    }
    displayCalibration();
    return;
  }

  // mode === 'measure'
  calibration.samples.push(sample);

  if (elapsed < MEASURE_MS) {
    displayCalibration();
    return;
  }

  if (calibration.samples.length < MIN_SAMPLES) {
    calibration.mode = 'review';
    displayCalibration();
    return;
  }

  const type = STEPS[calibration.step].type;

  if (type === 'neutral') {
    Object.assign(calibration, measureNeutral(calibration.samples));
  } else {
    const range = movementRange(type, calibration.samples, calibration.neutral);
    calibration.ranges[type] = range;

    if (!isMeasurable(type, range, calibration.noise)) {
      calibration.mode = 'review';
      displayCalibration();
      return;
    }
  }

  calibration.mode = 'done';
  calibration.startedAt = now;
  displayCalibration();
}

function cancelCalibration() {
  calibration = null;

  wizard.hidden = true;
  calibrationSummary.hidden = !profile;
  calibrateButton.disabled = !latest;

  resetGestures();
  filtered = null;

  // if there was an older setup we just keep using it
  if (profile) setGameRunning(true);

  feedbackBox.textContent = profile
    ? 'Previous face setup restored.'
    : 'Press Set Up My Face when you are ready.';

  updatePauseUI();
}

// ---------- Camera ----------

async function startCamera() {
  startButton.disabled = true;
  status.textContent = 'Loading facial tracking...';

  try {
    const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);

    landmarker = await FaceLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: FACE_MODEL },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true
    });

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user' },
      audio: false
    });

    video.srcObject = stream;
    await video.play();

    status.textContent = 'Camera ready. Press Set Up My Face.';
    requestAnimationFrame(detectFace);
  } catch (error) {
    startButton.disabled = false;
    status.textContent = `Camera error: ${error.message}`;
    console.error(error);
  }
}

function showDebugValues(raw) {
  el('eyebrowScore').textContent = `Eyebrows: ${raw.brow.toFixed(2)}`;
  el('eyeScore').textContent =
    `Eyes: ${raw.eyeLeft.toFixed(2)} / ${raw.eyeRight.toFixed(2)}`;
  el('smileScore').textContent =
    `Smile: ${Math.max(raw.smileLeft, raw.smileRight).toFixed(2)}`;
  el('puckerScore').textContent = `Lips: ${raw.pucker.toFixed(2)}`;
}

// ---------- Main loop ----------

function detectFace() {
  const now = performance.now();

  if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    lastVideoFrameAt = now;

    try {
      const raw = readFaceSample(landmarker.detectForVideo(video, now));

      if (!raw) {
        handleTrackingLoss(now);
      } else {
        onFace(raw, now);
        updatePauseUI();
      }
    } catch (error) {
      console.error(error);
      pauseGame('tracking');
      status.textContent = `Tracking error: ${error.message}`;
      updatePauseUI();
    }
  } else if (lastVideoFrameAt > 0 && now - lastVideoFrameAt >= VIDEO_STALL_MS) {
    // Safari on iPhone sometimes stops sending frames for a moment
    handleTrackingLoss(now);
  }

  requestAnimationFrame(detectFace);
}

function onFace(raw, now) {
  const wasMissing = !faceVisible;

  latest = raw;
  faceVisible = true;
  lastFaceSeenAt = now;

  recoverTracking(now, wasMissing);

  calibrateButton.disabled =
    Boolean(calibration) || getExerciseState().paused;

  showDebugValues(raw);

  if (calibration) {
    setGameRunning(false);

    if (calibration.awaitingFace) {
      calibration.awaitingFace = false;
      retryStep();
    }

    updateCalibration(raw);
    feedbackBox.textContent = 'Follow the instruction above.';
    return;
  }

  if (!profile) {
    resetGestures();
    feedbackBox.textContent = 'Press Set Up My Face to begin your adventure.';
    return;
  }

  playGame(raw, now);
}

function playGame(raw, now) {
  const moves = classifyMovements(smoothSample(raw), profile);

  if (!getExerciseState().levelComplete && !getExerciseState().paused) {
    setGameRunning(true);
  }

  const current = getExerciseState();

  // new challenge -> reset the eye exercise
  const key = `${current.level}:${current.completed}:${current.type}`;
  if (activeExerciseKey !== key) {
    activeExerciseKey = key;
    eyesSince = null;
    eyesUsed = false;
    eyesOpenFirst = false;
  }

  if (current.paused || current.levelComplete) {
    resetGestures();
  } else {
    handleMovements(moves, current, now);
  }

  showFeedback(now, moves.gentleEyes);
}

function handleMovements(moves, current, now) {
  const smileStarted = gestures.update('smile', moves.smile, now);
  const browStarted = gestures.update('eyebrow', moves.eyebrow, now);
  const lipsStarted = gestures.update('lips', moves.lips, now);

  const accept = (action, text) => {
    if (now - lastAcceptedAt < ACTION_COOLDOWN_MS) return;
    if (action()) {
      lastAcceptedAt = now;
      notify(text);
    }
  };

  if (!current.ready) {
    eyesSince = null;
    return;
  }

  if (now >= blockInputUntil) {
    if (current.type === 'smile' && smileStarted) {
      accept(collectStar, 'Great smile! You brought the forest light back!');
    } else if (current.type === 'eyebrow' && browStarted) {
      accept(jumpCharacter, 'Great eyebrow raise! The fox jumped!');
    } else if (current.type === 'lips' && lipsStarted) {
      accept(blowWind, 'Wonderful! The magic wind cleared the path.');
    }
  }

  if (current.type !== 'eyes') {
    eyesSince = null;
    return;
  }

  // Eyes: only counts if they were open before. Otherwise someone who
  // just keeps their eyes closed would get the shield immediately.
  if (now < blockInputUntil) {
    eyesSince = null;
    eyesOpenFirst = false;
  } else if (!moves.eyesClosed) {
    eyesOpenFirst = true;
    eyesSince = null;
    eyesUsed = false;
  } else if (eyesOpenFirst && !eyesUsed) {
    eyesSince ??= now;
    const hold = moves.gentleEyes ? GENTLE_EYE_HOLD_MS : EYE_HOLD_MS;

    if (now - eyesSince >= hold) {
      accept(activateShield, 'Shield activated! Great eye movement.');
      eyesUsed = true;
    }
  }
}

const HINTS = {
  smile: 'Smile to collect the light!',
  eyebrow: 'Raise your eyebrows to jump!',
  lips: 'Purse your lips to blow the leaves away!'
};

function showFeedback(now, gentleEyes) {
  const state = getExerciseState();
  let text;

  if (state.paused) {
    text = faceVisible
      ? 'Game paused. Press Continue when you are ready.'
      : 'Camera lost. Look at the camera to continue.';
  } else if (state.levelComplete) {
    text = 'Well done! Continue to the next chapter.';
  } else if (now < feedbackUntil) {
    text = feedback;
  } else if (state.phase === 'countdown') {
    text = `Get ready! ${state.countdown}…`;
  } else if (state.phase === 'approach') {
    text = 'Watch the forest. Your next challenge is approaching!';
  } else if (state.phase === 'ready' && state.type === 'eyes') {
    if (!eyesOpenFirst) text = 'Open your eyes first, then close gently.';
    else if (gentleEyes) text = 'Close your eyes gently. Gentle eye detection is active.';
    else text = 'Close both eyes gently and hold for a moment!';
  } else if (state.phase === 'ready') {
    text = HINTS[state.type];
  } else {
    text = 'Lovely movement!';
  }

  feedbackBox.textContent = text;
}

// Pause when the player switches tabs or the phone screen turns off
document.addEventListener('visibilitychange', () => {
  if (document.hidden && profile && !calibration) {
    pauseGame('background');
    resetGestures();
    updatePauseUI();
  }
});

pauseButton.addEventListener('click', manualPause);
resumeButton.addEventListener('click', manualResume);
startButton.addEventListener('click', startCamera);
calibrateButton.addEventListener('click', beginCalibration);
retryButton.addEventListener('click', retryStep);
gentleButton.addEventListener('click', useGentleSetting);
cancelButton.addEventListener('click', cancelCalibration);
