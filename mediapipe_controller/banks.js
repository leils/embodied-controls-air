import { assignHands, bothThumbsUp, createHoldCounter, createPoseTrigger, isOpenPalm } from "./vision.js";
import { createBankControl } from "./bankControl.js";
import { mountMidiRegistrationPulses } from "./bankMidiPulse.js";
import { mountBankHeaderClicks, mountBankMouseControls } from "./bankMouse.js";
import { describeLeft, leftIntent } from "./channels.js";
import { describeHandGesture } from "./bankGestures.js";
import { drawAllBankSpaces } from "./bankSpace.js";

const BANK_COUNT = 5;
const CHANNELS_PER_BANK = 17;
const MIDI_CHANNEL_COUNT = 16;

const readoutEl = document.getElementById("readout");

function channelKindMeta(n) {
  if (n === 5) {
    return { kind: "spacing" };
  }
  if (n >= 6 && n <= 8) {
    return { kind: "pose", side: "left", fingerCount: n - 5 };
  }
  if (n >= 9 && n <= 11) {
    return { kind: "pose", side: "right", fingerCount: n - 8 };
  }
  if (n >= 12 && n <= 14) {
    const pinchFinger = n === 12 ? "middle" : n === 13 ? "ring" : "pinky";
    return { kind: "thumbPinch", side: "left", pinchFinger };
  }
  if (n >= 15 && n <= 17) {
    const pinchFinger = n === 15 ? "middle" : n === 16 ? "ring" : "pinky";
    return { kind: "thumbPinch", side: "right", pinchFinger };
  }
  return {};
}

function bankChannelsFor(el, bankNumber) {
  const xyBlock = el.querySelector(".bank-xy-block");
  return Array.from({ length: CHANNELS_PER_BANK }, (_, i) => i + 1).map((n) => {
    const slot = (bankNumber - 1) * CHANNELS_PER_BANK + (n - 1);
    const midiChannel = (slot % MIDI_CHANNEL_COUNT) + 1;
    const cc = 1 + Math.floor(slot / MIDI_CHANNEL_COUNT);
    if (n <= 2) {
      return {
        number: n,
        midiChannel,
        cc,
        selected: false,
        value: 64,
        row: null,
        xyBlock,
        nameEl: xyBlock.querySelector(`input.channel-name[data-bank-channel="${n}"]`),
      };
    }
    const row = el.querySelector(`.channel[data-bank-channel="${n}"]`);
    const base = {
      number: n,
      midiChannel,
      cc,
      selected: false,
      value: n === 3 || n === 4 || n === 5 ? 64 : 0,
      row,
      xyBlock: null,
      nameEl: row?.querySelector(".channel-name"),
      ...channelKindMeta(n),
    };
    return base;
  });
}

const banks = Array.from({ length: BANK_COUNT }, (_, index) => index + 1).map((number) => {
  const el = document.querySelector(`[data-bank="${number}"]`);
  const channels = bankChannelsFor(el, number);
  return {
    number,
    el,
    channels,
    statusEl: el.querySelector(".bank-status"),
    control: createBankControl(channels),
  };
});

const LOCK_HINT = "both thumbs up to lock";

const toggleTrigger = createPoseTrigger(bothThumbsUp);
const bankHold = createHoldCounter();
let active = banks[0];
let choosing = false;
let pending = null;

function bankStatus(bank) {
  if (choosing && bank === pending) {
    return `selected · ${LOCK_HINT}`;
  }
  if (bank === active) {
    return choosing ? "current" : "active";
  }
  return "";
}

function render() {
  for (const bank of banks) {
    bank.el.classList.toggle("active", bank === active);
    bank.el.classList.toggle("choosing", choosing);
    bank.el.classList.toggle("pending", choosing && bank === pending);
    bank.statusEl.textContent = bankStatus(bank);
  }
  drawAllBankSpaces();
}

function resetAllTracking() {
  for (const bank of banks) {
    bank.control.reset();
  }
}

function startChoosing() {
  choosing = true;
  pending = null;
  bankHold.reset();
  resetAllTracking();
  render();
}

function lockBank() {
  choosing = false;
  active = pending ?? active;
  pending = null;
  resetAllTracking();
  render();
}

function chooseBank(left) {
  if (left && isOpenPalm(left) && banks.length > 4) {
    if (bankHold.step("5")) {
      pending = banks[4];
      render();
    }
    return;
  }
  const intent = leftIntent(left, Math.min(4, banks.length));
  if (intent.kind !== "select") {
    bankHold.reset();
    return;
  }
  if (bankHold.step(String(intent.number))) {
    pending = banks[intent.number - 1];
    render();
  }
}

export function reset() {
  toggleTrigger.reset();
  bankHold.reset();
  choosing = false;
  pending = null;
  resetAllTracking();
  render();
}

export function updateBanks(hands) {
  const fired = toggleTrigger.step(hands);
  if (fired) {
    if (choosing) {
      lockBank();
    } else {
      startChoosing();
    }
  }

  const { left, right } = assignHands(hands);
  if (choosing) {
    if (!fired) {
      chooseBank(left);
    }
    const target = pending ? `Bank ${pending.number} selected` : `staying on Bank ${active.number}`;
    readoutEl.textContent = `Choosing bank · ${describeLeft(left)} · ${target} · ${LOCK_HINT}`;
    return;
  }

  const result = fired ? { mode: "idle", motion: "—" } : active.control.update(left, right);
  const modeLabel =
    result.mode === "position"
      ? "Position X–Y–Z"
      : result.mode === "span"
        ? "Scale"
        : "idle";
  readoutEl.textContent = `Bank ${active.number} · ${describeHandGesture(left, "left")} · ${describeHandGesture(right, "right")} · ${modeLabel} · ${active.control.describeValues()}`;
}

export function selectBankByMouse(number) {
  const bank = banks[number - 1];
  if (!bank) {
    return;
  }
  if (choosing) {
    pending = bank;
    render();
    return;
  }
  if (bank === active) {
    return;
  }
  active = bank;
  resetAllTracking();
  render();
}

export function mountBanks() {
  mountBankHeaderClicks(banks, selectBankByMouse);
  for (const bank of banks) {
    bank.control.mount();
    mountMidiRegistrationPulses(bank.channels);
    mountBankMouseControls(bank);
  }
  render();
}