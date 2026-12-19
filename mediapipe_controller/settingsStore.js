const STORAGE_KEY = "mediapipe-controller-settings";

function readSaved() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

const STRENGTH_IDS = ["xzStrength", "yStrength", "zStrength", "scaleStrength"];

/** Older saves stored steps per full frame. 100% is now 127 steps per full frame. */
export function migrateStrengthToPercent() {
  const saved = readSaved();
  if (saved.strengthUnit === "percent") {
    return;
  }
  const next = { ...saved, strengthUnit: "percent" };
  for (const id of STRENGTH_IDS) {
    if (saved[id] == null) {
      continue;
    }
    const steps = Number(saved[id]);
    if (!Number.isFinite(steps)) {
      continue;
    }
    next[id] = String(Math.min(1000, Math.max(1, Math.round((steps / 127) * 100))));
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}

function writeSaved(fields) {
  const next = readSaved();
  next.strengthUnit = "percent";
  for (const id of fields) {
    const node = document.getElementById(id);
    if (!node) {
      continue;
    }
    next[id] = node.type === "checkbox" ? node.checked : node.value;
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}

/** Restore drawer controls from localStorage and keep them updated. */
export function bindStoredSettings(ids) {
  const saved = readSaved();
  for (const id of ids) {
    const node = document.getElementById(id);
    if (!node || saved[id] == null) {
      continue;
    }
    if (node.type === "checkbox") {
      node.checked = Boolean(saved[id]);
    } else {
      node.value = String(saved[id]);
    }
  }
  const persist = () => writeSaved(ids);
  for (const id of ids) {
    const node = document.getElementById(id);
    if (!node) {
      continue;
    }
    node.addEventListener("change", persist);
    node.addEventListener("input", persist);
  }
}
