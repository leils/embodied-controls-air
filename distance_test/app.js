import {
  FilesetResolver,
  GestureRecognizer,
  DrawingUtils,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";

const TASKS_VISION_VERSION = "0.10.18";
const WASM_ROOT = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";

const INDEX_MCP = 5;
const INDEX_PIP = 6;
const INDEX_DIP = 7;
const INDEX_TIP = 8;
/** Lax: index reads extended below this MCP-chain ratio (works when not upright). */
const INDEX_EXTEND_CHAIN_MIN = 0.88;
/** Non-index digits must exceed this to count as up and break index-only. */
const OTHER_FINGER_UP_CHAIN_MIN = 1.05;
const OTHER_FINGER_UP_WRIST_RATIO = 1.11;
const THUMB_UP_RATIO = 1.1;
const HOLD_FRAMES = 6;
const RELEASE_FRAMES = 6;
const SMOOTH_FRAMES = 5;
const VALUE_MIN = 0;
const VALUE_MAX = 127;
const DEFAULT_VALUE = 64;
/** Treat lock as equal-start when |d0| is below this (px). */
const EQUAL_START_MIN_PX = 6;
const EQUAL_START_SIZE_RATIO = 0.06;

const FINGER_DEFS = [
  { name: "thumb", tip: 4, pip: 3, mcp: 2 },
  { name: "index", tip: 8, pip: 6, mcp: 5 },
  { name: "middle", tip: 12, pip: 10, mcp: 9 },
  { name: "ring", tip: 16, pip: 14, mcp: 13 },
  { name: "pinky", tip: 20, pip: 18, mcp: 17 },
];

const video = document.getElementById("webcam");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const toggleBtn = document.getElementById("toggleCamera");
const statusEl = document.getElementById("status");
const poseHintEl = document.getElementById("poseHint");
const fpsEl = document.getElementById("fps");
const stateLabelEl = document.getElementById("stateLabel");
const valueDisplayEl = document.getElementById("valueDisplay");
const valueFillEl = document.getElementById("valueFill");
const distStrengthInput = document.getElementById("distStrength");
const distStrengthOut = document.getElementById("distStrengthOut");
const distDeadzoneInput = document.getElementById("distDeadzone");
const distDeadzoneOut = document.getElementById("distDeadzoneOut");
const leftPoseEl = document.getElementById("leftPose");
const leftSizeEl = document.getElementById("leftSize");
const leftLockEl = document.getElementById("leftLock");
const rightPoseEl = document.getElementById("rightPose");
const rightSizeEl = document.getElementById("rightSize");
const rightLockEl = document.getElementById("rightLock");
const gapNowEl = document.getElementById("gapNow");
const gapLockEl = document.getElementById("gapLock");
const gapDeltaEl = document.getElementById("gapDelta");
const lockModeEl = document.getElementById("lockMode");

let gestureRecognizer = null;
let cameraRunning = false;
let stream = null;
let rafId = null;
let lastVideoTime = -1;
let frameCount = 0;
let fpsTimer = 0;

let controlValue = DEFAULT_VALUE;
/** @type {{ signedD0: number, mode: "equal" | "unequal", originValue: number, sizeLeft0: number, sizeRight0: number } | null} */
let grab = null;
let poseGoodFrames = 0;
let poseBadFrames = 0;
const sizeSmoothLeft = [];
const sizeSmoothRight = [];

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function clampValue(value) {
  return Math.min(VALUE_MAX, Math.max(VALUE_MIN, Math.round(value)));
}

function readStrength() {
  const percent = Number(distStrengthInput.value);
  if (!Number.isFinite(percent)) {
    return VALUE_MAX * 2;
  }
  const clamped = Math.min(1000, Math.max(1, percent));
  return (clamped / 100) * VALUE_MAX;
}

function readDeadzone() {
  const steps = Number(distDeadzoneInput.value);
  if (!Number.isFinite(steps) || steps <= 0) {
    return 0;
  }
  return Math.min(0.1, steps / 100);
}

function fingerChainRatio(landmarks, tipIdx, pipIdx, mcpIdx) {
  const tip = landmarks[tipIdx];
  const pip = landmarks[pipIdx];
  const mcp = landmarks[mcpIdx];
  const tipMcp = Math.hypot(tip.x - mcp.x, tip.y - mcp.y);
  const pipMcp = Math.hypot(pip.x - mcp.x, pip.y - mcp.y);
  if (pipMcp < 1e-5) {
    return 0;
  }
  return tipMcp / pipMcp;
}

function wristExtendRatio(landmarks, tipIdx, pipIdx) {
  const wrist = landmarks[0];
  const tip = landmarks[tipIdx];
  const pip = landmarks[pipIdx];
  const tipDist = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
  const pipDist = Math.hypot(pip.x - wrist.x, pip.y - wrist.y);
  if (pipDist < 1e-5) {
    return 0;
  }
  return tipDist / pipDist;
}

/**
 * Lax index: MCP-chain and tip–PIP length (orientation-agnostic).
 * Does not require the finger to point "up" in the frame.
 */
function isIndexExtendedLax(landmarks) {
  if (!landmarks || landmarks.length < 21) {
    return false;
  }

  const chain = fingerChainRatio(landmarks, INDEX_TIP, INDEX_PIP, INDEX_MCP);
  if (chain >= INDEX_EXTEND_CHAIN_MIN) {
    return true;
  }

  if (wristExtendRatio(landmarks, INDEX_TIP, INDEX_PIP) >= 1.02) {
    return true;
  }

  const tip = landmarks[INDEX_TIP];
  const pip = landmarks[INDEX_PIP];
  const dip = landmarks[INDEX_DIP];
  const tipPip = Math.hypot(tip.x - pip.x, tip.y - pip.y);
  const pipDip = Math.hypot(pip.x - dip.x, pip.y - dip.y);
  if (pipDip > 1e-5 && tipPip / pipDip >= 0.45) {
    return true;
  }

  return false;
}

function isThumbClearlyUp(landmarks) {
  const indexMcp = landmarks[INDEX_MCP];
  const tip = landmarks[4];
  const pip = landmarks[3];
  const tipDist = Math.hypot(tip.x - indexMcp.x, tip.y - indexMcp.y);
  const pipDist = Math.hypot(pip.x - indexMcp.x, pip.y - indexMcp.y);
  return pipDist > 1e-5 && tipDist / pipDist >= THUMB_UP_RATIO;
}

/** Stricter than index lax — avoids false "up" on curled neighbors. */
function isDigitClearlyUp(landmarks, finger) {
  if (finger.name === "thumb") {
    return isThumbClearlyUp(landmarks);
  }
  const chain = fingerChainRatio(landmarks, finger.tip, finger.pip, finger.mcp);
  const wrist = wristExtendRatio(landmarks, finger.tip, finger.pip);
  return chain >= OTHER_FINGER_UP_CHAIN_MIN && wrist >= OTHER_FINGER_UP_WRIST_RATIO;
}

/** Index extended; thumb, middle, ring, pinky not clearly raised. */
function isIndexOnlyPose(landmarks) {
  if (!isIndexExtendedLax(landmarks)) {
    return false;
  }
  for (const finger of FINGER_DEFS) {
    if (finger.name === "index") {
      continue;
    }
    if (isDigitClearlyUp(landmarks, finger)) {
      return false;
    }
  }
  return true;
}

function indexSizePx(landmarks, width, height) {
  const mcp = landmarks[INDEX_MCP];
  const tip = landmarks[INDEX_TIP];
  return Math.hypot((tip.x - mcp.x) * width, (tip.y - mcp.y) * height);
}

function pushSmooth(history, value) {
  history.push(value);
  if (history.length > SMOOTH_FRAMES) {
    history.shift();
  }
  return history.reduce((sum, v) => sum + v, 0) / history.length;
}

function topCategory(categories) {
  return categories?.[0] ?? null;
}

function handednessCategories(results, index) {
  return results.handedness?.[index] ?? results.handednesses?.[index] ?? [];
}

function summarizeHand(index, results) {
  const landmarks = results.landmarks?.[index] ?? [];
  const handed = topCategory(handednessCategories(results, index));
  const handedness = handed?.categoryName ?? handed?.displayName ?? null;
  return {
    landmarks,
    handedness,
    screenX: landmarks[0] ? 1 - landmarks[0].x : 0.5,
  };
}

function assignHands(hands) {
  if (hands.length === 0) {
    return { left: null, right: null };
  }

  const hasHandedness = hands.some(
    (hand) => hand.handedness === "Left" || hand.handedness === "Right"
  );

  if (!hasHandedness) {
    const sorted = [...hands].sort((a, b) => a.screenX - b.screenX);
    if (sorted.length === 1) {
      return sorted[0].screenX < 0.5
        ? { left: sorted[0], right: null }
        : { left: null, right: sorted[0] };
    }
    return { left: sorted[0], right: sorted[sorted.length - 1] };
  }

  let left = null;
  let right = null;
  const extras = [];

  for (const hand of hands) {
    if (hand.handedness === "Left" && !left) {
      left = hand;
    } else if (hand.handedness === "Right" && !right) {
      right = hand;
    } else {
      extras.push(hand);
    }
  }

  for (const hand of extras) {
    if (!left) {
      left = hand;
    } else if (!right) {
      right = hand;
    }
  }

  return { left, right };
}

function applyDeadzone(deltaNorm) {
  const dz = readDeadzone();
  if (Math.abs(deltaNorm) < dz) {
    return 0;
  }
  return deltaNorm > 0 ? deltaNorm - dz : deltaNorm + dz;
}

function equalStartThreshold(sizeLeft, sizeRight) {
  const avg = (sizeLeft + sizeRight) / 2;
  return Math.max(EQUAL_START_MIN_PX, EQUAL_START_SIZE_RATIO * avg);
}

function lockModeForSizes(sizeLeft, sizeRight) {
  const signedD0 = sizeLeft - sizeRight;
  const mode =
    Math.abs(signedD0) < equalStartThreshold(sizeLeft, sizeRight) ? "equal" : "unequal";
  return { signedD0, mode };
}

/**
 * @returns {{ deltaNorm: number, valueFromOrigin: number }}
 */
function computeSizeControlDelta(d, grab, frameH) {
  const h = frameH || 1;
  const d0 = grab.signedD0;
  const absD0 = Math.abs(d0);

  if (grab.mode === "equal") {
    const rawSpread = (Math.abs(d) - absD0) / h;
    const deltaNorm = applyDeadzone(rawSpread);
    return { deltaNorm, valueFromOrigin: deltaNorm * readStrength() };
  }

  const rawAlign = (d0 - d) / h;
  const deltaNorm = applyDeadzone(rawAlign);
  return { deltaNorm, valueFromOrigin: -deltaNorm * readStrength() };
}

function updateControl(left, right, width, height) {
  const leftOk = left && isIndexOnlyPose(left.landmarks);
  const rightOk = right && isIndexOnlyPose(right.landmarks);
  const poseOk = Boolean(leftOk && rightOk);

  let sizeL = null;
  let sizeR = null;
  let signedD = null;
  let deltaNorm = null;
  let lockMode = null;

  if (leftOk) {
    sizeL = pushSmooth(sizeSmoothLeft, indexSizePx(left.landmarks, width, height));
  } else {
    sizeSmoothLeft.length = 0;
  }
  if (rightOk) {
    sizeR = pushSmooth(sizeSmoothRight, indexSizePx(right.landmarks, width, height));
  } else {
    sizeSmoothRight.length = 0;
  }

  if (poseOk && sizeL != null && sizeR != null) {
    poseBadFrames = 0;
    poseGoodFrames += 1;
    signedD = sizeL - sizeR;

    if (poseGoodFrames >= HOLD_FRAMES) {
      if (!grab) {
        const { signedD0, mode } = lockModeForSizes(sizeL, sizeR);
        grab = {
          signedD0,
          mode,
          originValue: controlValue,
          sizeLeft0: sizeL,
          sizeRight0: sizeR,
        };
      }

      lockMode = grab.mode;
      const frameH = height || 1;
      const { deltaNorm: norm, valueFromOrigin } = computeSizeControlDelta(
        signedD,
        grab,
        frameH
      );
      deltaNorm = norm;
      controlValue = clampValue(grab.originValue + valueFromOrigin);
    }
  } else {
    poseGoodFrames = 0;
    if (grab) {
      poseBadFrames += 1;
      if (poseBadFrames >= RELEASE_FRAMES) {
        grab = null;
        sizeSmoothLeft.length = 0;
        sizeSmoothRight.length = 0;
      }
    } else {
      poseBadFrames = 0;
    }
  }

  let state = "waiting";
  if (grab) {
    state = poseOk ? "tracking" : "holding";
  } else if (poseOk && poseGoodFrames > 0) {
    state = "arming";
  }

  return {
    state,
    leftOk,
    rightOk,
    sizeL,
    sizeR,
    signedD,
    signedD0: grab?.signedD0 ?? null,
    lockMode: lockMode ?? grab?.mode ?? null,
    deltaNorm,
  };
}

function renderUi(metrics) {
  stateLabelEl.textContent =
    metrics.state === "tracking"
      ? "Tracking"
      : metrics.state === "holding"
        ? "Holding"
        : metrics.state === "arming"
          ? "Arming…"
          : "Waiting";
  stateLabelEl.classList.toggle("tracking", metrics.state === "tracking");

  valueDisplayEl.textContent = String(controlValue);
  valueFillEl.style.width = `${(controlValue / VALUE_MAX) * 100}%`;

  leftPoseEl.textContent = metrics.leftOk ? "Pose: index only" : "Pose: need index only";
  leftPoseEl.className = `pose-line ${metrics.leftOk ? "ok" : "bad"}`;
  rightPoseEl.textContent = metrics.rightOk ? "Pose: index only" : "Pose: need index only";
  rightPoseEl.className = `pose-line ${metrics.rightOk ? "ok" : "bad"}`;

  leftSizeEl.textContent =
    metrics.sizeL != null ? `Size: ${metrics.sizeL.toFixed(1)} px` : "Size: —";
  rightSizeEl.textContent =
    metrics.sizeR != null ? `Size: ${metrics.sizeR.toFixed(1)} px` : "Size: —";

  if (grab) {
    leftLockEl.textContent = `At lock: ${grab.sizeLeft0.toFixed(1)} px`;
    rightLockEl.textContent = `At lock: ${grab.sizeRight0.toFixed(1)} px`;
    gapLockEl.textContent = `d₀ (L − R): ${grab.signedD0.toFixed(1)} px`;
  } else {
    leftLockEl.textContent = "At lock: —";
    rightLockEl.textContent = "At lock: —";
    gapLockEl.textContent = "d₀ (L − R): —";
  }

  if (metrics.lockMode === "equal") {
    lockModeEl.textContent = "Lock mode: Equal start (rise when sizes diverge)";
  } else if (metrics.lockMode === "unequal") {
    lockModeEl.textContent = "Lock mode: Unequal start (lower when converging / crossing)";
  } else {
    lockModeEl.textContent = "Lock mode: —";
  }

  gapNowEl.textContent =
    metrics.signedD != null ? `d (L − R): ${metrics.signedD.toFixed(1)} px` : "d (L − R): —";
  gapDeltaEl.textContent =
    metrics.deltaNorm != null
      ? `Control δ (normalized): ${metrics.deltaNorm.toFixed(4)}`
      : "Control δ (normalized): —";

  if (metrics.state === "tracking") {
    poseHintEl.textContent =
      metrics.lockMode === "unequal"
        ? "Bring sizes together or cross — value lowers; diverge further on the same side to raise."
        : "Spread the sizes apart (one closer, one farther) — value rises.";
  } else if (metrics.leftOk && metrics.rightOk) {
    poseHintEl.textContent = "Hold index-only on both hands to lock baseline sizes.";
  } else {
    poseHintEl.textContent = "Raise only your index finger on each hand (both in frame).";
  }
}

function drawResults(results, left, right) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!results.landmarks?.length) {
    return;
  }

  const drawingUtils = new DrawingUtils(ctx);
  for (const landmarks of results.landmarks) {
    const indexOnly = isIndexOnlyPose(landmarks);
    drawingUtils.drawConnectors(landmarks, GestureRecognizer.HAND_CONNECTIONS, {
      color: indexOnly ? "#5bd67b" : "#4a9eff",
      lineWidth: 3,
    });
    drawingUtils.drawLandmarks(landmarks, {
      color: "#e8e8e8",
      fillColor: indexOnly ? "#5bd67b" : "#4a9eff",
      radius: 4,
    });
  }

  for (const hand of [left, right]) {
    if (!hand?.landmarks) {
      continue;
    }
    const tip = hand.landmarks[INDEX_TIP];
    const mcp = hand.landmarks[INDEX_MCP];
    ctx.save();
    ctx.strokeStyle = "#ffd166";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tip.x * canvas.width, tip.y * canvas.height);
    ctx.lineTo(mcp.x * canvas.width, mcp.y * canvas.height);
    ctx.stroke();
    ctx.restore();
  }
}

function resizeCanvas() {
  const width = video.videoWidth || canvas.clientWidth;
  const height = video.videoHeight || canvas.clientHeight;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return { width, height };
}

function updateFps(now) {
  frameCount += 1;
  if (!fpsTimer) {
    fpsTimer = now;
  }
  const elapsed = now - fpsTimer;
  if (elapsed >= 1000) {
    const fps = Math.round((frameCount * 1000) / elapsed);
    fpsEl.textContent = `FPS: ${fps}`;
    frameCount = 0;
    fpsTimer = now;
  }
}

function predictLoop() {
  if (!cameraRunning) {
    return;
  }

  rafId = requestAnimationFrame(predictLoop);

  if (video.readyState < 2) {
    return;
  }

  const { width, height } = resizeCanvas();

  if (video.currentTime === lastVideoTime) {
    return;
  }
  lastVideoTime = video.currentTime;

  const now = performance.now();
  const results = gestureRecognizer.recognizeForVideo(video, now);
  const handCount = results.landmarks?.length ?? 0;
  const hands = [];
  for (let i = 0; i < handCount; i++) {
    hands.push(summarizeHand(i, results));
  }
  const { left, right } = assignHands(hands);

  const metrics = updateControl(left, right, width, height);
  drawResults(results, left, right);
  renderUi(metrics);
  updateFps(now);
}

function resetSessionState() {
  controlValue = DEFAULT_VALUE;
  grab = null;
  poseGoodFrames = 0;
  poseBadFrames = 0;
  sizeSmoothLeft.length = 0;
  sizeSmoothRight.length = 0;
}

async function startCamera() {
  stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: "user",
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
  cameraRunning = true;
  lastVideoTime = -1;
  frameCount = 0;
  fpsTimer = 0;
  toggleBtn.textContent = "Stop camera";
  setStatus("Camera running");
  predictLoop();
}

function stopCamera() {
  cameraRunning = false;
  if (rafId != null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (stream) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    stream = null;
  }
  video.srcObject = null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  fpsEl.textContent = "FPS: —";
  toggleBtn.textContent = "Start camera";
  setStatus("Camera stopped");
}

async function toggleCamera() {
  toggleBtn.disabled = true;
  try {
    if (cameraRunning) {
      stopCamera();
    } else {
      await startCamera();
    }
  } catch (err) {
    console.error(err);
    setStatus(`Camera error: ${err.message ?? err}`, true);
  } finally {
    toggleBtn.disabled = false;
  }
}

function bindSliders() {
  const syncStrength = () => {
    distStrengthOut.textContent = distStrengthInput.value;
  };
  const syncDeadzone = () => {
    const dz = readDeadzone();
    distDeadzoneOut.textContent = dz.toFixed(3);
  };
  distStrengthInput.addEventListener("input", syncStrength);
  distDeadzoneInput.addEventListener("input", syncDeadzone);
  syncStrength();
  syncDeadzone();
}

async function init() {
  bindSliders();
  renderUi({
    state: "waiting",
    leftOk: false,
    rightOk: false,
    sizeL: null,
    sizeR: null,
    signedD: null,
    signedD0: null,
    lockMode: null,
    deltaNorm: null,
  });

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "getUserMedia is unavailable. Serve this page over http://localhost (not file://)."
      );
    }

    setStatus("Loading MediaPipe model…");
    const vision = await FilesetResolver.forVisionTasks(WASM_ROOT);
    gestureRecognizer = await GestureRecognizer.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: MODEL_URL,
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numHands: 2,
    });

    setStatus("Model ready — start the camera");
    toggleBtn.disabled = false;
    toggleBtn.addEventListener("click", toggleCamera);
  } catch (err) {
    console.error(err);
    setStatus(`Init failed: ${err.message ?? err}`, true);
  }
}

resetSessionState();
init();