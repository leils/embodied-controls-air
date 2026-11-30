import {
  HOLD_FRAMES,
  INDEX_TIP,
  isClosedFist,
  isOpenPalm,
  isPinching,
  isThumbGesture,
  landmarkDistance,
} from "./vision.js";
import { showMidiChannel } from "./midi.js";
import {
  channelDeadzoneValue,
  channelStrengthValue,
  clampChannelValue,
  registerChannelGroup,
  renderBankChannel,
  renderBankXy,
  setChannelValue,
} from "./channels.js";

const pinchClutchInput = document.getElementById("pinchClutch");
const bankSpanStrengthInput = document.getElementById("bankSpanStrength");

function spanStrength() {
  const value = Number(bankSpanStrengthInput?.value);
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.min(1000, Math.max(1, value));
}

/** Bank wrist XY: ignore tiny movement on both axes together (not per-axis). */
function deadzoneXY(dx, dy) {
  const dz = channelDeadzoneValue();
  if (Math.hypot(dx, dy) < dz) {
    return { dx: 0, dy: 0 };
  }
  return { dx, dy };
}

/** Left finger count for bank playing modes (not bank pick). */
function leftPlayFingers(left) {
  if (!left || isClosedFist(left) || isOpenPalm(left) || isThumbGesture(left)) {
    return null;
  }
  if (isPinching(left.landmarks)) {
    return null;
  }
  const count = left.fingersUp;
  if (count === 1 || count === 2) {
    return count;
  }
  return null;
}

function bothHandsPinching(left, right) {
  return left && right && isPinching(left.landmarks) && isPinching(right.landmarks);
}

/**
 * Fixed gesture → channel mapping for one bank (four channels).
 */
export function createBankControl(channels) {
  registerChannelGroup(channels);

  let posGrab = null;
  let trackY = null;
  let spanGrab = null;
  let settleFrames = 0;
  let lastMode = "idle";

  function ch(n) {
    return channels.find((channel) => channel.number === n);
  }

  function renderAll(mode) {
    const on =
      mode === "position"
        ? new Set([1, 2])
        : mode === "index"
          ? new Set([3])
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

  function applyPosition(left, right) {
    if (leftPlayFingers(left) !== 1 || !right) {
      posGrab = null;
      if (right && !isClosedFist(right)) {
        settleFrames = Math.max(settleFrames, HOLD_FRAMES);
      }
      return false;
    }
    if (!isClosedFist(right)) {
      posGrab = null;
      if (isThumbGesture(right)) {
        settleFrames = HOLD_FRAMES;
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
    const c1 = ch(1);
    const c2 = ch(2);
    if (!posGrab) {
      posGrab = { ox: x, oy: y, v1: c1.value, v2: c2.value };
    }
    const strength = channelStrengthValue();
    const { dx, dy } = deadzoneXY(posGrab.ox - x, posGrab.oy - y);
    const v1 = clampChannelValue(Math.round(posGrab.v1 + dx * strength));
    const v2 = clampChannelValue(Math.round(posGrab.v2 + dy * strength));
    setChannelValue(c1, v1);
    setChannelValue(c2, v2);
    if (c1.xyBlock) {
      renderBankXy(c1.xyBlock, channels, { mapping: true });
    }
    return true;
  }

  function applyIndexPinch(left, right) {
    if (leftPlayFingers(left) !== 2 || !right) {
      trackY = null;
      return false;
    }
    if (pinchClutchInput.checked && !isPinching(right.landmarks)) {
      trackY = null;
      return false;
    }
  const channel = ch(3);
    const y = right.landmarks[INDEX_TIP].y;
    if (trackY == null) {
      trackY = y;
      return true;
    }
    const deltaUp = trackY - y;
    trackY = y;
    if (Math.abs(deltaUp) < channelDeadzoneValue()) {
      return true;
    }
    const value = clampChannelValue(Math.round(channel.value + deltaUp * channelStrengthValue()));
    if (setChannelValue(channel, value)) {
      renderBankChannel(channel, { mapping: true });
    }
    return true;
  }

  function applySpan(left, right) {
    if (!bothHandsPinching(left, right)) {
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
    if (bothHandsPinching(left, right)) {
      posGrab = null;
      trackY = null;
      applySpan(left, right);
      if (lastMode !== "span") {
        renderAll("span");
      }
      lastMode = "span";
      return { mode: "span", motion: "both pinch" };
    }
    if (leftPlayFingers(left) === 2 && right && isPinching(right.landmarks)) {
      posGrab = null;
      spanGrab = null;
      applyIndexPinch(left, right);
      if (lastMode !== "index") {
        renderAll("index");
      }
      lastMode = "index";
      return { mode: "index", motion: "index y" };
    }
    if (leftPlayFingers(left) === 1 && right && isClosedFist(right)) {
      trackY = null;
      spanGrab = null;
      applyPosition(left, right);
      if (lastMode !== "position") {
        renderAll("position");
      }
      lastMode = "position";
      return { mode: "position", motion: "fist xy" };
    }

    trackY = null;
    spanGrab = null;
    posGrab = null;
    if (lastMode !== "idle") {
      renderAll("idle");
    }
    lastMode = "idle";
    return { mode: "idle", motion: "—" };
  }

  function reset() {
    posGrab = null;
    trackY = null;
    spanGrab = null;
    settleFrames = 0;
    lastMode = "idle";
    renderAll("idle");
  }

  function mount() {
    const c1 = ch(1);
    const xyBlock = c1?.xyBlock;
    for (const channel of channels) {
      if (channel.number <= 2 && xyBlock) {
        const midiLabel = xyBlock.querySelector(`[data-midi-for="${channel.number}"]`);
        if (midiLabel) {
          midiLabel.textContent = `MIDI ${channel.midiChannel}`;
        }
        channel.nameEl?.addEventListener("click", (event) => event.preventDefault());
        continue;
      }
      if (!channel.row) {
        continue;
      }
      showMidiChannel(channel.row, channel.midiChannel);
      renderBankChannel(channel);
      for (const input of channel.row.querySelectorAll("input")) {
        input.addEventListener("click", (event) => event.preventDefault());
        input.addEventListener("input", () => renderBankChannel(channel));
      }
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