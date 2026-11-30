import { assignHands, bothThumbsUp, createHoldCounter, createPoseTrigger } from "./vision.js";
import { createBankControl } from "./bankControl.js";
import { describeLeft, leftIntent } from "./channels.js";

const BANK_MIDI_START = 9;
const CHANNELS_PER_BANK = 4;

const readoutEl = document.getElementById("readout");

function bankChannelsFor(el, bankNumber) {
  const xyBlock = el.querySelector(".bank-xy-block");
  const midiStart = BANK_MIDI_START + (bankNumber - 1) * CHANNELS_PER_BANK;
  return [1, 2, 3, 4].map((n) => {
    const midiChannel = midiStart + n - 1;
    if (n <= 2) {
      return {
        number: n,
        midiChannel,
        selected: false,
        value: 0,
        row: null,
        xyBlock,
        nameEl: xyBlock.querySelector(`input.channel-name[data-bank-channel="${n}"]`),
      };
    }
    const row = el.querySelector(`.channel[data-bank-channel="${n}"]`);
    return {
      number: n,
      midiChannel,
      selected: false,
      value: 0,
      row,
      xyBlock: null,
      nameEl: row.querySelector(".channel-name"),
    };
  });
}

const banks = [1, 2].map((number) => {
  const el = document.querySelector(`[data-bank="${number}"]`);
  const channels = bankChannelsFor(el, number);
  return {
    number,
    el,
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
  const intent = leftIntent(left, banks.length);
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
      ? "Position ch1–2"
      : result.mode === "index"
        ? "Index ch3"
        : result.mode === "span"
          ? "Span ch4"
          : "idle";
  readoutEl.textContent = `Bank ${active.number} · ${describeLeft(left)} · ${modeLabel} · ${active.control.describeValues()}`;
}

export function mountBanks() {
  for (const bank of banks) {
    bank.control.mount();
  }
  render();
}