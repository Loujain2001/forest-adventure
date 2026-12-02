# Forest Adventure – The Enchanted Trail

A browser game controlled with facial movements. A fox runs through a forest and
the player helps it with four movements:

| Movement         | In the game                 |
| ---------------- | --------------------------- |
| Smile            | collect the light           |
| Raise eyebrows   | the fox jumps               |
| Close both eyes  | magic shield                |
| Purse lips       | wind blows the path clear   |

There are 3 chapters with 12 challenges each (3 per movement). The speed can
be set to *relaxed*, *normal* or *challenge*.

## How it works

1. **Face tracking** – [MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker)
   runs directly in the browser and returns blendshape values (0–1) for every
   frame, e.g. `mouthSmileLeft` or `eyeBlinkLeft`.
2. **Face setup** – before playing, the player does every movement once. From
   the relaxed face we get the normal values and how much they jitter; from the
   movements we get how strong each movement is for this person. That gives
   personal thresholds, so the game also works for people who can only make
   small movements.
3. **Detection** – the values are smoothed, compared with the thresholds and a
   movement has to be held for a short time before it counts.

The video never leaves the device. Everything is processed locally in the browser.

## Project structure

```
index.html            page layout
src/main.js           camera, face setup flow, connects tracking with the game
src/calibration.js    face setup calculations (thresholds, noise)
src/gestures.js       reads MediaPipe output and detects the movements
src/game.js           game logic and canvas drawing
src/style.css         styles
test/                 unit tests for calibration.js and gestures.js
```

## Run it

Requires Node.js 18+ and a webcam.

```bash
npm install
npm run dev
```

Then open the URL that Vite prints (usually http://localhost:5173).
The camera only works on `localhost` or over HTTPS.

In dev mode the game can also be tested without a camera:
`S` = smile, `Space` = eyebrows, `E` = eyes, `W` = lips.

```bash
npm test          # unit tests
npm run build     # production build in dist/
```
