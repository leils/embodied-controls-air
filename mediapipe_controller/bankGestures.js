import {
  activeThumbPinch,
  fingerFlags,
  isClosedFist,
  isThumbGesture,
} from "./vision.js";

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

function pinchTierActive(hand) {
  if (!hand?.pinches || isClosedFist(hand)) {
    return false;
  }
  return Object.values(hand.pinches).some(Boolean);
}

/**
 * Per-hand gesture priority: thumbs > fist > pinch > fingers (1–3 pose) > none.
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
  if (pinchTierActive(hand)) {
    return {
      tier: "pinch",
      pinchFinger: activeThumbPinch(hand),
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