import {
  FilesetResolver,
  GestureRecognizer,
  DrawingUtils,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";

const TASKS_VISION_VERSION = "0.10.18";
const WASM_ROOT = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";

const THUMB_TIP = 4;
export const INDEX_TIP = 8;
export const HOLD_FRAMES = 6;
/** Thumb–finger tip distance in normalized image coords (0–1). */
const PINCH_GAP = 0.055;
const PINCH_ENTER_GAP = 0.045;
const PINCH_EXIT_GAP = 0.065;
const pinchLatches = new Map();

const PINCH_FINGERS = [
  { name: "index", tip: INDEX_TIP },
  { name: "middle", tip: 12 },
  { name: "ring", tip: 16 },
  { name: "pinky", tip: 20 },
];
const FRAME_MARGIN = 0.1;

const FINGERS = [
  { name: "index", tip: 8, pip: 6 },
  { name: "middle", tip: 12, pip: 10 },
  { name: "ring", tip: 16, pip: 14 },
  { name: "pinky", tip: 20, pip: 18 },
];

const video = document.getElementById("webcam");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");

export async function createRecognizer() {
  const vision = await FilesetResolver.forVisionTasks(WASM_ROOT);
  return GestureRecognizer.createFromOptions(vision, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
    runningMode: "VIDEO",
    numHands: 2,
  });
}

function topCategory(categories) {
  return categories?.[0] ?? null;
}

function isFingerUp(landmarks, finger) {
  const wrist = landmarks[0];
  const tip = landmarks[finger.tip];
  const pip = landmarks[finger.pip];
  const tipDist = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
  const pipDist = Math.hypot(pip.x - wrist.x, pip.y - wrist.y);
  return tipDist > pipDist * 1.08;
}

/** Index, middle, ring, pinky — same order as channel finger counts (thumb ignored). */
export function fingerFlags(landmarks) {
  return FINGERS.map((finger) => isFingerUp(landmarks, finger));
}

function countFingersUp(landmarks) {
  return fingerFlags(landmarks).filter(Boolean).length;
}

export function landmarkDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pinchTipGap(landmarks, fingerTip = INDEX_TIP) {
  return landmarkDistance(landmarks[THUMB_TIP], landmarks[fingerTip]);
}

/** Instant geometric thumb–index pinch (no hysteresis); useful for debugging. */
export function isPinching(landmarks) {
  return pinchTipGap(landmarks, INDEX_TIP) < PINCH_GAP;
}

function pinchTrackKey(hand, index, fingerName) {
  const base =
    hand.handedness === "Left" || hand.handedness === "Right"
      ? hand.handedness
      : `track${index}`;
  return `${base}:${fingerName}`;
}

function stepStabilizedPinch(landmarks, key, fingerTip) {
  const gap = pinchTipGap(landmarks, fingerTip);
  let latched = pinchLatches.get(key);
  if (latched == null) {
    latched = false;
  }
  if (latched) {
    if (gap >= PINCH_EXIT_GAP) {
      latched = false;
    }
  } else if (gap < PINCH_ENTER_GAP) {
    latched = true;
  }
  pinchLatches.set(key, latched);
  return latched;
}

/** Stabilized thumb–finger pinch from {@link readHands} (`hand.pinches`). */
export function handThumbPinch(hand, finger) {
  const name = finger === "pink" ? "pinky" : finger;
  return Boolean(hand?.pinches?.[name]);
}

/**
 * Among latched pinches on this hand, return the finger with smallest tip gap.
 * Ties favor index, then middle, ring, pinky.
 */
export function activeThumbPinch(hand) {
  if (!hand?.pinches || !hand.landmarks) {
    return null;
  }
  let best = null;
  let bestGap = Infinity;
  for (const { name, tip } of PINCH_FINGERS) {
    if (!hand.pinches[name]) {
      continue;
    }
    const gap = pinchTipGap(hand.landmarks, tip);
    if (gap < bestGap) {
      bestGap = gap;
      best = name;
    }
  }
  return best;
}

/** Stabilized thumb–index pinch from {@link readHands} (`hand.pinching`). */
export function handIsPinching(hand) {
  return Boolean(hand?.pinching);
}

function summarizeHand(index, results) {
  const landmarks = results.landmarks[index];
  const gesture = topCategory(results.gestures?.[index]);
  const handed = topCategory(results.handedness?.[index]);
  const handedness = handed?.categoryName ?? handed?.displayName ?? null;
  return {
    landmarks,
    gestureName: gesture?.categoryName ?? gesture?.displayName ?? "None",
    gestureScore: gesture?.score ?? 0,
    fingersUp: countFingersUp(landmarks),
    screenX: 1 - landmarks[0].x,
    handedness,
  };
}

function assignByScreenPosition(hands) {
  const sorted = [...hands].sort((a, b) => a.screenX - b.screenX);
  if (sorted.length === 0) {
    return { left: null, right: null };
  }
  if (sorted.length === 1) {
    return sorted[0].screenX < 0.5
      ? { left: sorted[0], right: null }
      : { left: null, right: sorted[0] };
  }
  return { left: sorted[0], right: sorted[sorted.length - 1] };
}

/** Prefer MediaPipe handedness so a hand keeps its side when it crosses the frame. */
export function assignHands(hands) {
  if (hands.length === 0) {
    return { left: null, right: null };
  }

  const hasHandedness = hands.some((hand) => hand.handedness === "Left" || hand.handedness === "Right");
  if (!hasHandedness) {
    return assignByScreenPosition(hands);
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

export function isClosedFist(hand) {
  return hand.gestureName === "Closed_Fist" && hand.gestureScore >= 0.5;
}

export function isOpenPalm(hand) {
  return hand.gestureName === "Open_Palm" && hand.gestureScore >= 0.5;
}

export function isThumbUp(hand) {
  return hand.gestureName === "Thumb_Up" && hand.gestureScore >= 0.5;
}

export function isThumbGesture(hand) {
  return (hand.gestureName === "Thumb_Up" || hand.gestureName === "Thumb_Down") && hand.gestureScore >= 0.5;
}

export function bothThumbsUp(hands) {
  return hands.length >= 2 && hands.every(isThumbUp);
}

/**
 * Fires once when a pose has held for HOLD_FRAMES. Re-arms only after the pose
 * has been gone for HOLD_FRAMES, so a recognizer flicker while holding does not
 * fire again.
 */
export function createPoseTrigger(matches) {
  let frames = 0;
  let latched = false;
  return {
    step(hands) {
      const on = matches(hands);
      if (on === latched) {
        frames = 0;
        return false;
      }
      frames += 1;
      if (frames < HOLD_FRAMES) {
        return false;
      }
      frames = 0;
      latched = on;
      return on;
    },
    reset() {
      frames = 0;
      latched = false;
    },
  };
}

export function bothFists(hands) {
  return hands.length >= 2 && hands.every(isClosedFist);
}

export function bothOpen(hands) {
  return hands.length >= 2 && hands.every((hand) => !isClosedFist(hand));
}

/** Reports true once, on the frame a key has been stepped HOLD_FRAMES times in a row. */
export function createHoldCounter() {
  let key = "";
  let frames = 0;
  return {
    step(next) {
      frames = next === key ? frames + 1 : 1;
      key = next;
      return frames === HOLD_FRAMES;
    },
    reset() {
      key = "";
      frames = 0;
    },
  };
}

export function readHands(recognizer, videoEl) {
  const results = recognizer.recognizeForVideo(videoEl, performance.now());
  const activeKeys = new Set();
  const hands = (results.landmarks ?? []).map((_, index) => {
    const hand = summarizeHand(index, results);
    const pinches = {};
    for (const { name, tip } of PINCH_FINGERS) {
      const key = pinchTrackKey(hand, index, name);
      activeKeys.add(key);
      pinches[name] = stepStabilizedPinch(hand.landmarks, key, tip);
    }
    hand.pinches = pinches;
    hand.pinching = pinches.index;
    return hand;
  });
  for (const key of pinchLatches.keys()) {
    if (!activeKeys.has(key)) {
      pinchLatches.delete(key);
    }
  }
  return { results, hands };
}

function resizeCanvas() {
  const width = video.videoWidth || canvas.clientWidth;
  const height = video.videoHeight || canvas.clientHeight;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

function drawActiveFrame() {
  const x = FRAME_MARGIN * canvas.width;
  const y = FRAME_MARGIN * canvas.height;
  ctx.strokeStyle = "rgba(232, 232, 232, 0.55)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, canvas.width - x * 2, canvas.height - y * 2);
}

export function drawHands(results, hands, pinch) {
  resizeCanvas();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawActiveFrame();
  if (!results.landmarks?.length) {
    return;
  }
  const drawingUtils = new DrawingUtils(ctx);
  for (const landmarks of results.landmarks) {
    drawingUtils.drawConnectors(landmarks, GestureRecognizer.HAND_CONNECTIONS, {
      color: "#4a9eff",
      lineWidth: 3,
    });
    drawingUtils.drawLandmarks(landmarks, {
      color: "#e8e8e8",
      fillColor: "#4a9eff",
      radius: 4,
    });
  }
  if (!pinch || hands.length < 2) {
    return;
  }
  const a = hands[0].landmarks[INDEX_TIP];
  const b = hands[1].landmarks[INDEX_TIP];
  ctx.beginPath();
  ctx.moveTo(a.x * canvas.width, a.y * canvas.height);
  ctx.lineTo(b.x * canvas.width, b.y * canvas.height);
  ctx.strokeStyle = pinch.active ? "#4a9eff" : "#9a9a9a";
  ctx.lineWidth = 2;
  ctx.stroke();
}

export function clearOverlay() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}
