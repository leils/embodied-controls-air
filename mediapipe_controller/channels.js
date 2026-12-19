import {
  HOLD_FRAMES,
  INDEX_TIP,
  assignHands,
  createHoldCounter,
  isClosedFist,
  isOpenPalm,
  handIsPinching,
  isThumbGesture,
} from "./vision.js";
import { sendMidi, showMidiChannel } from "./midi.js";
import { drawAllBankSpaces, drawBankSpace } from "./bankSpace.js";

const readoutEl = document.getElementById("readout");
const pinchClutchInput = document.getElementById("pinchClutch");
const xzStrengthInput = document.getElementById("xzStrength");
const yStrengthInput = document.getElementById("yStrength");
const channelDeadzoneInput = document.getElementById("channelDeadzone");

const CHANNEL_MIN = 0;
const CHANNEL_MAX = 127;

/** Every channel list created through createChannelControl, so settings changes reach all of them. */
const groups = [];

function channelRange() {
  return { min: CHANNEL_MIN, max: CHANNEL_MAX };
}

/** 100% means one full frame of travel covers 0–127. */
function readStrength(input) {
  const percent = Number(input?.value);
  if (!Number.isFinite(percent)) {
    return CHANNEL_MAX * 2;
  }
  const clamped = Math.min(1000, Math.max(1, percent));
  return (clamped / 100) * CHANNEL_MAX;
}

function channelDeadzone() {
  const value = Number(channelDeadzoneInput.value);
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(0.1, value);
}

export function clampChannelValue(value) {
  const { min, max } = channelRange();
  return Math.min(max, Math.max(min, value));
}

export function xzStrengthValue() {
  return readStrength(xzStrengthInput);
}

export function yStrengthValue() {
  return readStrength(yStrengthInput);
}

export function zStrengthValue() {
  return readStrength(document.getElementById("zStrength"));
}

export function scaleStrengthValue() {
  return readStrength(document.getElementById("scaleStrength"));
}

export function channelDeadzoneValue() {
  return channelDeadzone();
}

/** Include bank (or other) channel lists in Min/Max clamp passes. */
export function registerChannelGroup(channels) {
  groups.push(channels);
}

export function setChannelValue(channel, value) {
  const next = clampChannelValue(value);
  if (next === channel.value) {
    return false;
  }
  channel.value = next;
  sendMidi(channel);
  return true;
}

function renderChannel(channel) {
  const { min, max } = channelRange();
  const range = channel.row.querySelector('input[type="range"]');
  range.min = String(min);
  range.max = String(max);
  channel.row.classList.toggle("selected", channel.selected);
  const box = channel.row.querySelector('input[type="checkbox"]');
  if (box) {
    box.checked = channel.selected;
  }
  range.value = String(channel.value);
  channel.row.querySelector("output").textContent = String(channel.value);
}

function xyPercent(value, min, max) {
  if (max === min) {
    return 50;
  }
  return ((value - min) / (max - min)) * 100;
}

/** Channels 1–2 on the bank position pad (not separate sliders). */
export function renderBankXy(xyBlock, channels, { mapping = false } = {}) {
  if (!xyBlock) {
    return;
  }
  const c1 = channels.find((c) => c.number === 1);
  const c2 = channels.find((c) => c.number === 2);
  if (!c1 || !c2) {
    return;
  }
  const { min, max } = channelRange();
  xyBlock.classList.toggle("active-mapping", mapping);
  const dot = xyBlock.querySelector(".bank-xy-dot");
  dot.style.left = `${xyPercent(c1.value, min, max)}%`;
  dot.style.top = `${100 - xyPercent(c2.value, min, max)}%`;
  xyBlock.querySelector('[data-xy-out="1"]').textContent = String(c1.value);
  xyBlock.querySelector('[data-xy-out="2"]').textContent = String(c2.value);
  const bank = xyBlock.closest("[data-bank]");
  if (bank) {
    drawBankSpace(bank, { mapping });
  }
}

const SCALE_CUBE_MIN = 0.5;
const SCALE_CUBE_MAX = 1.25;

function cubeScaleFromValue(value) {
  const t = Math.min(127, Math.max(0, value)) / 127;
  return SCALE_CUBE_MIN + t * (SCALE_CUBE_MAX - SCALE_CUBE_MIN);
}

export function renderScaleCube(row, value) {
  const cube = row.querySelector(".scale-cube");
  if (cube) {
    cube.style.setProperty("--cube-scale", String(cubeScaleFromValue(value)));
  }
  const out = row.querySelector("output");
  if (out) {
    out.textContent = String(value);
  }
}

/** Bank rows: no selection checkbox; optional active-mapping highlight. */
export function renderBankChannel(channel, { mapping = false } = {}) {
  if (channel.xyBlock) {
    const group = groups.find((g) => g.includes(channel));
    if (!group) {
      return;
    }
    renderBankXy(channel.xyBlock, group, {
      mapping: mapping || channel.xyBlock.classList.contains("active-mapping"),
    });
    return;
  }
  if (!channel.row) {
    return;
  }
  channel.row.classList.toggle("active-mapping", mapping);
  if (channel.row.classList.contains("channel-scale")) {
    renderScaleCube(channel.row, channel.value);
    return;
  }
  const { min, max } = channelRange();
  const range = channel.row.querySelector('input[type="range"]');
  if (!range) {
    return;
  }
  range.min = String(min);
  range.max = String(max);
  range.value = String(channel.value);
  channel.row.querySelector("output").textContent = String(channel.value);
  if (channel.row.classList.contains("channel-y")) {
    const bank = channel.row.closest("[data-bank]");
    if (bank) {
      drawBankSpace(bank, { mapping });
    }
  }
}

function renderAnyChannel(channel) {
  if (channel.xyBlock || channel.row?.closest("[data-bank]")) {
    const mapping = channel.xyBlock
      ? channel.xyBlock.classList.contains("active-mapping")
      : channel.row.classList.contains("active-mapping");
    renderBankChannel(channel, { mapping });
    return;
  }
  renderChannel(channel);
}

function applyChannelSettings() {
  for (const channels of groups) {
    for (const channel of channels) {
      const next = clampChannelValue(channel.value);
      if (next !== channel.value) {
        channel.value = next;
        sendMidi(channel);
      }
      renderAnyChannel(channel);
    }
  }
}

/**
 * Left-hand intent. A fist clears, 1..maxFingers fingers selects that number.
 * An open palm holds: it reads as four fingers up, and would otherwise select
 * the fourth item whenever both hands open.
 */
export function leftIntent(hand, maxFingers) {
  if (!hand) {
    return { kind: "absent" };
  }
  if (isClosedFist(hand)) {
    return { kind: "deselect" };
  }
  if (isOpenPalm(hand)) {
    return { kind: "hold" };
  }
  if (hand.fingersUp >= 1 && hand.fingersUp <= maxFingers) {
    return { kind: "select", number: hand.fingersUp };
  }
  return { kind: "hold" };
}

export function describeLeft(left) {
  if (!left) {
    return "Left: —";
  }
  if (isClosedFist(left)) {
    return "Left: fist";
  }
  if (isOpenPalm(left)) {
    return "Left: open";
  }
  if (isThumbGesture(left)) {
    return "Left: thumb";
  }
  return `Left: ${left.fingersUp} fingers`;
}

export function describeRight(right, motion) {
  if (!right) {
    return "Right: —";
  }
  if (motion === "fist" || motion === "thumb") {
    return `Right: ${motion}`;
  }
  if (pinchClutchInput?.checked && !handIsPinching(right)) {
    return "Right: pinch to move";
  }
  return `Right index: ${motion}`;
}

export function describeChannel(channel) {
  return channel ? `Channel ${channel.number} = ${channel.value}` : "No channel";
}

/**
 * Selection and value control for one list of channels: the left hand picks
 * a channel, right index motion nudges its value.
 */
export function createChannelControl(channels) {
  groups.push(channels);
  const hold = createHoldCounter();
  /** Last right-index y while tracking relative height. */
  let trackY = null;
  /** Frames to skip after a right fist or thumb, so the fingers uncurling does not raise the value. */
  let settleFrames = 0;
  let frozenLabel = "fist";

  function selected() {
    return channels.find((channel) => channel.selected) ?? null;
  }

  function select(number) {
    let changed = false;
    for (const channel of channels) {
      const isSelected = channel.number === number;
      if (channel.selected !== isSelected) {
        channel.selected = isSelected;
        changed = true;
        renderChannel(channel);
      }
    }
    if (changed) {
      trackY = null;
    }
  }

  function applyLeft(left) {
    const intent = leftIntent(left, channels.length);
    if (intent.kind === "absent" || intent.kind === "hold") {
      hold.reset();
      return;
    }
    const key = intent.kind === "deselect" ? "none" : String(intent.number);
    if (hold.step(key)) {
      select(intent.kind === "deselect" ? null : intent.number);
    }
  }

  /**
   * Raising the finger (y decreases) increases the value; lowering decreases it.
   * Still fingers leave the value alone. Returns a short motion label for the readout.
   */
  function adjustByIndexHeight(y) {
    const channel = selected();
    if (!channel) {
      trackY = null;
      return "hold";
    }
    if (trackY == null) {
      trackY = y;
      return "ready";
    }
    const deltaUp = trackY - y;
    trackY = y;
    if (Math.abs(deltaUp) < channelDeadzone()) {
      return "still";
    }
    const value = clampChannelValue(Math.round(channel.value + deltaUp * xzStrengthValue()));
    if (value !== channel.value) {
      channel.value = value;
      renderChannel(channel);
      sendMidi(channel);
    }
    return deltaUp > 0 ? "up" : "down";
  }

  function applyRight(right) {
    if (!right) {
      trackY = null;
      return "—";
    }
    if (isClosedFist(right) || isThumbGesture(right)) {
      trackY = null;
      settleFrames = HOLD_FRAMES;
      frozenLabel = isClosedFist(right) ? "fist" : "thumb";
      return frozenLabel;
    }
    if (settleFrames > 0) {
      settleFrames -= 1;
      trackY = null;
      return frozenLabel;
    }
    if (pinchClutchInput?.checked && !handIsPinching(right)) {
      trackY = null;
      return "—";
    }
    return adjustByIndexHeight(right.landmarks[INDEX_TIP].y);
  }

  /** Returns the right-hand motion label. */
  function update(left, right) {
    applyLeft(left);
    return applyRight(right);
  }

  function reset() {
    trackY = null;
    settleFrames = 0;
    hold.reset();
  }

  function mount() {
    for (const channel of channels) {
      showMidiChannel(channel.row, channel.midiChannel);
      renderChannel(channel);
      for (const input of channel.row.querySelectorAll("input")) {
        input.addEventListener("click", (event) => event.preventDefault());
        input.addEventListener("input", () => renderChannel(channel));
      }
    }
  }

  return { update, select, selected, reset, mount };
}

const individual = createChannelControl(
  [1, 2, 3, 4].map((number) => ({
    number,
    midiChannel: number,
    selected: false,
    value: 0,
    row: document.querySelector(`[data-channel="${number}"]`),
  }))
);

export function reset() {
  individual.reset();
}

export function updateChannels(hands) {
  const { left, right } = assignHands(hands);
  const motion = individual.update(left, right);
  readoutEl.textContent = `${describeLeft(left)} · ${describeRight(right, motion)} · ${describeChannel(individual.selected())}`;
}

export function mountChannels() {
  const scaleStrengthInput = document.getElementById("scaleStrength");
  for (const input of [
    xzStrengthInput,
    yStrengthInput,
    document.getElementById("zStrength"),
    channelDeadzoneInput,
    scaleStrengthInput,
  ]) {
    if (input) {
      input.addEventListener("change", applyChannelSettings);
    }
  }
  individual.mount();
}
