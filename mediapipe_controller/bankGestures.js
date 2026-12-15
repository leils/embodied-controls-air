import {
  fingerFlags,
  isClosedFist,
  isThumbGesture,
  landmarkDistance,
} from "./vision.js";

const THUMB_TIP = 4;
const PINCH_TIPS = [
  { name: "index", tip: 8 },
  { name: "middle", tip: 12 },
  { name: "ring", tip: 16 },
  { name: "pinky", tip: 20 },
];

/**
 * Exact “N fingers up” pose (index through pinky), same rules as bank channels 6–8 / 9–11.
 */
export function matchesFingerPose(hand, fingerCount) {
  if (!hand || isClosedFist(hand)) {
    return false;
  }
  const flags = fingerFlags(hand.landmarks);
  for (let i = 0; i < 4; i += 1) {
    if (flags[i] !== i < fingerCount) {
      return false;
    }
  }
  return true;
}

/**
 * Thumb–middle/ring/pinky counts as a pinch only when that finger is down and every
 * other non-thumb finger is extended (avoids curled fingers grazing the thumb during poses).
 */
export function isAltThumbPinchValid(hand, pinchedName) {
  if (!hand?.landmarks) {
    return false;
  }
  const flags = fingerFlags(hand.landmarks);
  const pinchedIndex = PINCH_TIPS.findIndex((f) => f.name === pinchedName);
  if (pinchedIndex < 0) {
    return false;
  }
  if (flags[pinchedIndex]) {
    return false;
  }
  for (let i = 0; i < 4; i += 1) {
    if (i === pinchedIndex) {
      continue;
    }
    if (!flags[i]) {
      return false;
    }
  }
  return true;
}

/** Latched pinch that passes index or alt-thumb rules; smallest gap wins among qualifiers. */
export function qualifyingPinchFinger(hand) {
  if (!hand?.pinches || !hand.landmarks || isClosedFist(hand)) {
    return null;
  }
  let best = null;
  let bestGap = Infinity;
  for (const { name, tip } of PINCH_TIPS) {
    if (!hand.pinches[name]) {
      continue;
    }
    if (name !== "index" && !isAltThumbPinchValid(hand, name)) {
      continue;
    }
    const gap = landmarkDistance(hand.landmarks[THUMB_TIP], hand.landmarks[tip]);
    if (gap < bestGap) {
      bestGap = gap;
      best = name;
    }
  }
  return best;
}

/**
 * Per-hand gesture priority: thumbs > fist > pinch > fingers (1–3 pose) > none.
 * Non-index pinches use {@link isAltThumbPinchValid}; index pinch stays geometric only.
 */
export function classifyHand(hand) {
  if (!hand) {
    return { tier: "none", pinchFinger: null, fingerCount: null };
  }
  if (isThumbGesture(hand)) {
    return { tier: "thumbs", pinchFinger: null, fingerCount: null };
  }
  if (isClosedFist(hand)) {
    return { tier: "fist", pinchFinger: null, fingerCount: null };
  }
  const pinchFinger = qualifyingPinchFinger(hand);
  if (pinchFinger) {
    return {
      tier: "pinch",
      pinchFinger,
      fingerCount: null,
    };
  }
  for (const fingerCount of [1, 2, 3]) {
    if (matchesFingerPose(hand, fingerCount)) {
      return { tier: "fingers", pinchFinger: null, fingerCount };
    }
  }
  return { tier: "none", pinchFinger: null, fingerCount: null };
}

/** Short readout fragment, e.g. `Left: pinch(index)`. */
export function describeHandGesture(hand, side) {
  const prefix = side === "left" ? "Left" : "Right";
  if (!hand) {
    return `${prefix}: —`;
  }
  const { tier, pinchFinger, fingerCount } = classifyHand(hand);
  switch (tier) {
    case "thumbs":
      return `${prefix}: thumb`;
    case "fist":
      return `${prefix}: fist`;
    case "pinch":
      return `${prefix}: pinch(${pinchFinger ?? "?"})`;
    case "fingers":
      return `${prefix}: pose(${fingerCount})`;
    default:
      return `${prefix}: —`;
  }
}