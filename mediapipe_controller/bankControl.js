import { HOLD_FRAMES, INDEX_TIP, landmarkDistance } from "./vision.js";
import { classifyHand, matchesFingerPose } from "./bankGestures.js";
import { showMidiChannel } from "./midi.js";
import {
  channelDeadzoneValue,
  xzStrengthValue,
  yStrengthValue,
  zStrengthValue,
  scaleStrengthValue,
  clampChannelValue,
  registerChannelGroup,
  renderBankChannel,
  renderBankXy,
  setChannelValue,
} from "./channels.js";

/** Frames a new control pose must hold before switching away from the current mode. */
const MODE_SWITCH_FRAMES = 8;
/** Frames left-only Spacing must hold before it arms (avoids flicker after both-hand pinch). */
const LEFT_SPACING_ARM_FRAMES = 8;
/** Frames to ignore left Spacing after both-hand pinch releases. */
const SPAN_EXIT_SPACING_COOLDOWN = 14;

const PINCH_FINGER_TIP = {
  middle: 12,
  ring: 16,
  pinky: 20,
};

const WRIST = 0;
const INDEX_MCP = 5;
const MIDDLE_MCP = 9;
const PINKY_MCP = 17;
/** Wrist follow. Lower is smoother and slower. */
const FIST_SMOOTH = 0.28;
/** Fist size is noisier than the wrist, so Z follows more slowly. */
const FIST_SIZE_SMOOTH = 0.16;

/** Average of palm width and wrist-to-middle-knuckle, in fractions of the frame. */
function fistSpan(landmarks) {
  const palmWidth = landmarkDistance(landmarks[INDEX_MCP], landmarks[PINKY_MCP]);
  const wristToMiddle = landmarkDistance(landmarks[WRIST], landmarks[MIDDLE_MCP]);
  return (palmWidth + wristToMiddle) / 2;
}

function smoothToward(current, target, alpha) {
  return current + (target - current) * alpha;
}

function spanStrength() {
  return scaleStrengthValue();
}

/** Bank wrist XY: ignore tiny movement on both axes together (not per-axis). */
function deadzoneXY(dx, dy) {
  const dz = channelDeadzoneValue();
  if (Math.hypot(dx, dy) < dz) {
    return { dx: 0, dy: 0 };
  }
  return { dx, dy };
}

function isIndexPinchTier(hand) {
  const c = classifyHand(hand);
  return c.tier === "pinch" && c.pinchFinger === "index";
}

function bothHandsIndexPinching(left, right) {
  return isIndexPinchTier(left) && isIndexPinchTier(right);
}

/** Left Spacing: left index pinch only; both-hand index → Scale instead. */
function leftOnlyIndexPinching(left, right) {
  return isIndexPinchTier(left) && !isIndexPinchTier(right);
}

function desiredMode(left, right) {
  if (bothHandsIndexPinching(left, right)) {
    return "span";
  }
  const rightClass = classifyHand(right);
  if (rightClass.tier === "fist") {
    return "position";
  }
  return "idle";
}

/**
 * Gesture → channel mapping (see {@link classifyHand} priority).
 * Channels 1–17: primary right modes, left/right poses, thumb–M/R/P pinches (12–17).
 */
export function createBankControl(channels) {
  registerChannelGroup(channels);

  let posGrab = null;
  let spanGrab = null;
  let trackSpacingY = null;
  let spacingArmFrames = 0;
  let spanExitSpacingCooldown = 0;
  let wasBothHandsPinching = false;
  const leftPoseTrackY = new Map();
  const rightPoseTrackY = new Map();
  const thumbPinchTrackY = new Map();
  let settleFrames = 0;
  let activeMode = "idle";
  let pendingMode = "idle";
  let pendingModeFrames = 0;

  function ch(n) {
    return channels.find((channel) => channel.number === n);
  }

  function renderAll(mode) {
    const on =
      mode === "position"
        ? new Set([1, 2, 3])
        : mode === "span"
          ? new Set([4])
          : new Set();
    const c1 = ch(1);
    if (c1?.xyBlock) {
      renderBankXy(c1.xyBlock, channels, { mapping: on.has(1) || on.has(2) });
    }
    for (const channel of channels) {
      if (channel.number >= 3) {
        renderBankChannel(channel, { mapping: on.has(channel.number) });
      }
    }
  }

  function clearGrabs() {
    posGrab = null;
    spanGrab = null;
  }

  function tickSpanSpacingCooldown(left, right) {
    const both = bothHandsIndexPinching(left, right);
    if (wasBothHandsPinching && !both) {
      spanExitSpacingCooldown = SPAN_EXIT_SPACING_COOLDOWN;
    }
    wasBothHandsPinching = both;
    if (both) {
      spanExitSpacingCooldown = SPAN_EXIT_SPACING_COOLDOWN;
      spacingArmFrames = 0;
      trackSpacingY = null;
      return;
    }
    if (spanExitSpacingCooldown > 0) {
      spanExitSpacingCooldown -= 1;
    }
  }

  function spacingPinchActive(left, right) {
    return (
      spanExitSpacingCooldown === 0 &&
      leftOnlyIndexPinching(left, right)
    );
  }

  function applyLeftSpacing(left, right) {
    const channel = ch(5);
    if (!channel) {
      return;
    }
    if (!spacingPinchActive(left, right)) {
      spacingArmFrames = 0;
      trackSpacingY = null;
      renderBankChannel(channel, { mapping: false });
      return;
    }
    spacingArmFrames += 1;
    const y = left.landmarks[INDEX_TIP].y;
    if (spacingArmFrames < LEFT_SPACING_ARM_FRAMES) {
      trackSpacingY = null;
      renderBankChannel(channel, { mapping: false });
      return;
    }
    if (trackSpacingY == null) {
      trackSpacingY = y;
      renderBankChannel(channel, { mapping: true });
      return;
    }
    const deltaUp = trackSpacingY - y;
    trackSpacingY = y;
    if (Math.abs(deltaUp) < channelDeadzoneValue()) {
      renderBankChannel(channel, { mapping: true });
      return;
    }
    const value = clampChannelValue(Math.round(channel.value + deltaUp * yStrengthValue()));
    if (setChannelValue(channel, value)) {
      renderBankChannel(channel, { mapping: true });
    } else {
      renderBankChannel(channel, { mapping: true });
    }
  }

  function applyFingerTipDelta(hand, channel, tipIndex, trackMap) {
    if (!hand?.landmarks) {
      trackMap.delete(channel.number);
      renderBankChannel(channel, { mapping: false });
      return;
    }
    const y = hand.landmarks[tipIndex].y;
    let trackY = trackMap.get(channel.number);
    if (trackY == null) {
      trackMap.set(channel.number, y);
      renderBankChannel(channel, { mapping: true });
      return;
    }
    const deltaUp = trackY - y;
    trackMap.set(channel.number, y);
    if (Math.abs(deltaUp) < channelDeadzoneValue()) {
      renderBankChannel(channel, { mapping: true });
      return;
    }
    const value = clampChannelValue(Math.round(channel.value + deltaUp * yStrengthValue()));
    if (setChannelValue(channel, value)) {
      renderBankChannel(channel, { mapping: true });
    } else {
      renderBankChannel(channel, { mapping: true });
    }
  }

  function applyFingerPose(hand, channel, trackMap) {
    if (!channel?.fingerCount) {
      return;
    }
    if (!matchesFingerPose(hand, channel.fingerCount)) {
      trackMap.delete(channel.number);
      renderBankChannel(channel, { mapping: false });
      return;
    }
    applyFingerTipDelta(hand, channel, INDEX_TIP, trackMap);
  }

  function clearLeftAuxChannels() {
    const spacing = ch(5);
    if (spacing) {
      spacingArmFrames = 0;
      trackSpacingY = null;
      renderBankChannel(spacing, { mapping: false });
    }
    for (const channel of channels) {
      if (channel.kind === "pose" && channel.side === "left") {
        leftPoseTrackY.delete(channel.number);
        renderBankChannel(channel, { mapping: false });
      }
    }
  }

  function applyLeftChannels(left, right) {
    tickSpanSpacingCooldown(left, right);
    const leftClass = classifyHand(left);

    if (bothHandsIndexPinching(left, right)) {
      clearLeftAuxChannels();
      return;
    }
    if (leftClass.tier === "thumbs" || leftClass.tier === "fist") {
      clearLeftAuxChannels();
      return;
    }
    applyLeftSpacing(left, right);
    for (const channel of channels) {
      if (channel.kind !== "pose" || channel.side !== "left") {
        continue;
      }
      if (
        leftClass.tier === "fingers" &&
        leftClass.fingerCount === channel.fingerCount
      ) {
        applyFingerPose(left, channel, leftPoseTrackY);
      } else {
        leftPoseTrackY.delete(channel.number);
        renderBankChannel(channel, { mapping: false });
      }
    }
  }

  function clearRightPoseChannels() {
    for (const channel of channels) {
      if (channel.kind === "pose" && channel.side === "right") {
        rightPoseTrackY.delete(channel.number);
        renderBankChannel(channel, { mapping: false });
      }
    }
  }

  function clearThumbPinchChannels(side) {
    for (const channel of channels) {
      if (channel.kind !== "thumbPinch" || channel.side !== side) {
        continue;
      }
      thumbPinchTrackY.delete(channel.number);
      renderBankChannel(channel, { mapping: false });
    }
  }

  function applySideThumbPinches(hand, side) {
    const handClass = classifyHand(hand);
    if (!hand || handClass.tier === "thumbs" || handClass.tier === "fist") {
      clearThumbPinchChannels(side);
      return;
    }
    for (const channel of channels) {
      if (channel.kind !== "thumbPinch" || channel.side !== side) {
        continue;
      }
      if (
        handClass.tier === "pinch" &&
        handClass.pinchFinger === channel.pinchFinger
      ) {
        const tipIndex = PINCH_FINGER_TIP[channel.pinchFinger];
        applyFingerTipDelta(hand, channel, tipIndex, thumbPinchTrackY);
      } else {
        thumbPinchTrackY.delete(channel.number);
        renderBankChannel(channel, { mapping: false });
      }
    }
  }

  function applyThumbPinchChannels(left, right) {
    if (bothHandsIndexPinching(left, right)) {
      clearThumbPinchChannels("left");
      clearThumbPinchChannels("right");
      return;
    }
    applySideThumbPinches(left, "left");
    applySideThumbPinches(right, "right");
  }

  function applyRightChannels(right) {
    const rightClass = classifyHand(right);
    if (!right || rightClass.tier === "thumbs" || rightClass.tier === "fist") {
      clearRightPoseChannels();
      return;
    }
    for (const channel of channels) {
      if (channel.kind !== "pose" || channel.side !== "right") {
        continue;
      }
      if (
        rightClass.tier === "fingers" &&
        rightClass.fingerCount === channel.fingerCount
      ) {
        applyFingerPose(right, channel, rightPoseTrackY);
      } else {
        rightPoseTrackY.delete(channel.number);
        renderBankChannel(channel, { mapping: false });
      }
    }
  }

  function stepActiveMode(left, right) {
    const next = desiredMode(left, right);
    if (next === pendingMode) {
      pendingModeFrames += 1;
    } else {
      pendingMode = next;
      pendingModeFrames = 1;
    }
    if (pendingModeFrames < MODE_SWITCH_FRAMES || pendingMode === activeMode) {
      return activeMode;
    }
    if (activeMode === "span" && next !== "span") {
      spanExitSpacingCooldown = Math.max(spanExitSpacingCooldown, SPAN_EXIT_SPACING_COOLDOWN);
    }
    activeMode = pendingMode;
    clearGrabs();
    settleFrames = 0;
    renderAll(activeMode);
    return activeMode;
  }

  function applyPosition(right) {
    const rightClass = classifyHand(right);
    if (!right || rightClass.tier !== "fist") {
      posGrab = null;
      if (right && rightClass.tier !== "fist") {
        settleFrames = Math.max(settleFrames, HOLD_FRAMES);
      }
      return false;
    }
    if (settleFrames > 0) {
      settleFrames -= 1;
      posGrab = null;
      return false;
    }

    const wrist = right.landmarks[0];
    const x = wrist.x;
    const y = wrist.y;
    const span = fistSpan(right.landmarks);
    const c1 = ch(1);
    const c2 = ch(2);
    const c3 = ch(3);
    if (!posGrab) {
      posGrab = {
        ox: x,
        oy: y,
        span,
        sx: x,
        sy: y,
        sspan: span,
        v1: c1.value,
        v2: c2.value,
        v3: c3.value,
      };
    } else {
      posGrab.sx = smoothToward(posGrab.sx, x, FIST_SMOOTH);
      posGrab.sy = smoothToward(posGrab.sy, y, FIST_SMOOTH);
      posGrab.sspan = smoothToward(posGrab.sspan, span, FIST_SIZE_SMOOTH);
    }
    const strength = xzStrengthValue();
    const { dx, dy } = deadzoneXY(posGrab.ox - posGrab.sx, posGrab.oy - posGrab.sy);
    const v1 = clampChannelValue(Math.round(posGrab.v1 + dx * strength));
    const v3 = clampChannelValue(Math.round(posGrab.v3 + dy * strength));
    let v2 = posGrab.v2;
    if (posGrab.span > 0 && posGrab.sspan > 0) {
      const spanMoved = Math.abs(posGrab.sspan - posGrab.span) >= channelDeadzoneValue();
      const sizeDelta = spanMoved ? posGrab.sspan / posGrab.span - 1 : 0;
      v2 = clampChannelValue(Math.round(posGrab.v2 + sizeDelta * zStrengthValue()));
    }
    setChannelValue(c1, v1);
    setChannelValue(c2, v2);
    setChannelValue(c3, v3);
    if (c1.xyBlock) {
      renderBankXy(c1.xyBlock, channels, { mapping: true });
    }
    renderBankChannel(c3, { mapping: true });
    return true;
  }

  function applySpan(left, right) {
    if (!bothHandsIndexPinching(left, right)) {
      spanGrab = null;
      return false;
    }
    const span = landmarkDistance(left.landmarks[INDEX_TIP], right.landmarks[INDEX_TIP]);
    const channel = ch(4);
    if (!spanGrab) {
      spanGrab = { originSpan: span, originValue: channel.value };
    }
    const value = clampChannelValue(
      Math.round(spanGrab.originValue + (span - spanGrab.originSpan) * spanStrength())
    );
    if (setChannelValue(channel, value)) {
      renderBankChannel(channel, { mapping: true });
    }
    return true;
  }

  /** Returns a short mode label and motion hint for the readout. */
  function update(left, right) {
    const mode = stepActiveMode(left, right);
    applyLeftChannels(left, right);
    applyRightChannels(right);
    applyThumbPinchChannels(left, right);

    if (mode === "span") {
      applySpan(left, right);
      return { mode: "span", motion: "both pinch" };
    }
    if (mode === "position") {
      applyPosition(right);
      return { mode: "position", motion: "fist xyz" };
    }

    clearGrabs();
    return { mode: "idle", motion: "—" };
  }

  function reset() {
    clearGrabs();
    trackSpacingY = null;
    spacingArmFrames = 0;
    spanExitSpacingCooldown = 0;
    wasBothHandsPinching = false;
    leftPoseTrackY.clear();
    rightPoseTrackY.clear();
    thumbPinchTrackY.clear();
    settleFrames = 0;
    activeMode = "idle";
    pendingMode = "idle";
    pendingModeFrames = 0;
    renderAll("idle");
    for (const channel of channels) {
      if (channel.number >= 5) {
        renderBankChannel(channel, { mapping: false });
      }
    }
  }

  function mount() {
    const c1 = ch(1);
    const xyBlock = c1?.xyBlock;
    for (const channel of channels) {
      if (channel.number <= 2 && xyBlock) {
        const midiLabel = xyBlock.querySelector(`[data-midi-for="${channel.number}"]`);
        if (midiLabel) {
          midiLabel.textContent = channel.cc > 1
            ? `MIDI ${channel.midiChannel} · CC ${channel.cc}`
            : `MIDI ${channel.midiChannel}`;
        }
        continue;
      }
      if (!channel.row) {
        continue;
      }
      showMidiChannel(channel.row, channel.midiChannel, channel.cc);
      renderBankChannel(channel);
    }
    if (xyBlock) {
      renderBankXy(xyBlock, channels);
    }
  }

  function describeValues() {
    const values = channels.map((c) => `ch${c.number}=${c.value}`).join(" ");
    return values;
  }

  return { update, reset, mount, describeValues };
}