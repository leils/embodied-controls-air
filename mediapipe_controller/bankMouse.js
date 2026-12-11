import {
  clampChannelValue,
  renderBankChannel,
  renderBankXy,
  setChannelValue,
} from "./channels.js";

function bindPointerDrag(el, onPointer) {
  if (!el || el.dataset.mouseBound === "1") {
    return;
  }
  el.dataset.mouseBound = "1";

  let dragging = false;

  function move(event) {
    if (!dragging) {
      return;
    }
    onPointer(event.clientX, event.clientY);
  }

  function stop() {
    dragging = false;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
  }

  el.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    dragging = true;
    el.setPointerCapture?.(event.pointerId);
    onPointer(event.clientX, event.clientY);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  });
}

function valueFromVertical(clientY, rect) {
  const t = (clientY - rect.top) / rect.height;
  const clamped = Math.min(1, Math.max(0, t));
  return clampChannelValue(Math.round(127 - clamped * 127));
}

function applyXyFromPointer(pad, clientX, clientY, channels) {
  const rect = pad.getBoundingClientRect();
  const xPct = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const yPct = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  const c1 = channels.find((c) => c.number === 1);
  const c2 = channels.find((c) => c.number === 2);
  if (!c1 || !c2 || !c1.xyBlock) {
    return;
  }
  const v1 = clampChannelValue(Math.round(xPct * 127));
  const v2 = clampChannelValue(Math.round(127 - yPct * 127));
  setChannelValue(c1, v1);
  setChannelValue(c2, v2);
  renderBankXy(c1.xyBlock, channels);
}

export function mountBankMouseControls(bank) {
  const { el, channels } = bank;
  const pad = el.querySelector(".bank-xy");
  if (pad) {
    bindPointerDrag(pad, (x, y) => applyXyFromPointer(pad, x, y, channels));
  }

  const scaleCh = channels.find((c) => c.number === 4);
  const scaleView = el.querySelector(".scale-cube-view");
  if (scaleView && scaleCh) {
    bindPointerDrag(scaleView, (_x, y) => {
      const value = valueFromVertical(y, scaleView.getBoundingClientRect());
      setChannelValue(scaleCh, value);
      renderBankChannel(scaleCh);
    });
  }

  const yCh = channels.find((c) => c.number === 3);
  const yRange = yCh?.row?.querySelector('input[type="range"]');
  if (yRange && yCh && yRange.dataset.mouseBound !== "1") {
    yRange.dataset.mouseBound = "1";
    yRange.addEventListener("input", () => {
      setChannelValue(yCh, Number(yRange.value));
      renderBankChannel(yCh);
    });
  }
}

export function mountBankHeaderClicks(banks, onSelectBank) {
  for (const bank of banks) {
    const header = bank.el.querySelector(".bank-header");
    if (!header || header.dataset.clickBound === "1") {
      continue;
    }
    header.dataset.clickBound = "1";
    header.classList.add("bank-header-clickable");
    header.addEventListener("click", () => onSelectBank(bank.number));
  }
}