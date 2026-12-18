import {
  FilesetResolver,
  HandLandmarker,
  DrawingUtils,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";

const TASKS_VISION_VERSION = "0.10.18";
const WASM_ROOT = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const WRIST = 0;
const PALM_LANDMARKS = [0, 5, 9, 13, 17];
const TRAIL_LIMIT = 36;
const PLOT_RANGE = 1.6;
/** Front hands must be this far apart in image Y before their order picks the side hand. */
const SIDE_ORDER_GAP = 0.05;

const frontVideo = document.getElementById("frontVideo");
const sideVideo = document.getElementById("sideVideo");
const frontOverlay = document.getElementById("frontOverlay");
const sideOverlay = document.getElementById("sideOverlay");
const frontSelect = document.getElementById("frontCamera");
const sideSelect = document.getElementById("sideCamera");
const toggleBtn = document.getElementById("toggleCameras");
const statusEl = document.getElementById("status");
const fpsEl = document.getElementById("fps");
const xValue = document.getElementById("xValue");
const yValue = document.getElementById("yValue");
const zValue = document.getElementById("zValue");
const trackStatus = document.getElementById("trackStatus");
const flipDepth = document.getElementById("flipDepth");
const depthScaleInput = document.getElementById("depthScale");
const depthScaleOut = document.getElementById("depthScaleOut");
const topPlot = document.getElementById("topPlot");
const frontPlot = document.getElementById("frontPlot");
const spacePlot = document.getElementById("spacePlot");

const front = {
  video: frontVideo,
  canvas: frontOverlay,
  landmarker: null,
  stream: null,
  lastResults: null,
  lastVideoTime: -1,
  lastTs: 0,
};
const side = {
  video: sideVideo,
  canvas: sideOverlay,
  landmarker: null,
  stream: null,
  lastResults: null,
  lastVideoTime: -1,
  lastTs: 0,
};

let devices = [];
let modelReady = false;
let permissionOk = false;
let usingCpu = false;
let running = false;
let tracking = false;
let rafId = null;
let frameCount = 0;
let fpsTimer = 0;
/** Image-space samples. Projected again when depth flip or scale changes. */
let trail = [];
/** Last side palm, so a vertical offset between cameras does not swap the depth hand. */
let lastSidePalm = null;
let spaceYaw = 0;
let spacePitch = 0.32;

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function depthSign() {
  return flipDepth.checked ? -1 : 1;
}

function depthScale() {
  return Number(depthScaleInput.value) || 1;
}

function palmCenter(landmarks) {
  let x = 0;
  let y = 0;
  for (const index of PALM_LANDMARKS) {
    x += landmarks[index].x;
    y += landmarks[index].y;
  }
  const n = PALM_LANDMARKS.length;
  return { x: x / n, y: y / n };
}

/**
 * Front image X is unmirrored: the person's right hand sits on the left.
 * Height is front-camera only. Side-camera X is forward/back, then flipped
 * and scaled so +Z points toward the front camera.
 */
function project(sample) {
  return {
    x: 0.5 - sample.frontX,
    y: 0.5 - sample.frontY,
    z: (sample.sideX - 0.5) * depthSign() * depthScale(),
  };
}

function handednessList(results, index) {
  return results?.handednesses?.[index] ?? results?.handedness?.[index] ?? [];
}

function findRightHand(results) {
  const hands = results?.landmarks ?? [];
  let best = null;
  let bestScore = -1;
  for (let i = 0; i < hands.length; i++) {
    const top = handednessList(results, i)[0];
    const name = top?.categoryName ?? top?.displayName ?? "";
    if (name.toLowerCase() !== "right") {
      continue;
    }
    const score = top?.score ?? 0;
    if (score >= bestScore) {
      bestScore = score;
      best = { index: i, landmarks: hands[i], score };
    }
  }
  return best;
}

function matchSideHand(sideResults, frontResults, frontHand) {
  const hands = sideResults?.landmarks ?? [];
  if (hands.length === 0 || !frontHand) {
    return null;
  }

  const frontY = frontHand.landmarks[WRIST].y;
  if (hands.length === 1) {
    return { index: 0, landmarks: hands[0] };
  }

  const ordered = hands.map((landmarks, index) => ({
    landmarks,
    index,
    y: landmarks[WRIST].y,
  }));
  ordered.sort((a, b) => a.y - b.y);

  const frontHands = frontResults?.landmarks ?? [];
  const others = frontHands.filter((_, index) => index !== frontHand.index);
  const orderedByFront =
    others.length > 0 &&
    others.every((landmarks) => Math.abs(landmarks[WRIST].y - frontY) >= SIDE_ORDER_GAP);

  let chosen = null;
  if (orderedByFront) {
    let rank = 0;
    for (const landmarks of others) {
      if (landmarks[WRIST].y < frontY) {
        rank += 1;
      }
    }
    chosen = ordered[Math.min(rank, ordered.length - 1)];
  } else if (lastSidePalm) {
    let bestDist = Infinity;
    for (const hand of ordered) {
      const palm = palmCenter(hand.landmarks);
      const dist = Math.hypot(palm.x - lastSidePalm.x, palm.y - lastSidePalm.y);
      if (dist < bestDist) {
        bestDist = dist;
        chosen = hand;
      }
    }
  } else {
    let bestDelta = Infinity;
    for (const hand of ordered) {
      const delta = Math.abs(hand.y - frontY);
      if (delta < bestDelta) {
        bestDelta = delta;
        chosen = hand;
      }
    }
  }

  return { index: chosen.index, landmarks: chosen.landmarks };
}

function resizeOverlay(video, canvas) {
  const width = video.videoWidth || canvas.clientWidth;
  const height = video.videoHeight || canvas.clientHeight;
  if (width && height && (canvas.width !== width || canvas.height !== height)) {
    canvas.width = width;
    canvas.height = height;
  }
}

function drawHands(canvas, results, chosenIndex) {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const landmarks = results?.landmarks ?? [];
  if (landmarks.length === 0) {
    return;
  }

  const utils = new DrawingUtils(ctx);
  landmarks.forEach((hand, index) => {
    const chosen = index === chosenIndex;
    utils.drawConnectors(hand, HandLandmarker.HAND_CONNECTIONS, {
      color: chosen ? "#4a9eff" : "#666666",
      lineWidth: chosen ? 3 : 2,
    });
    utils.drawLandmarks(hand, {
      color: chosen ? "#e8e8e8" : "#888888",
      fillColor: chosen ? "#4a9eff" : "#555555",
      radius: chosen ? 3 : 2,
    });
  });

  if (chosenIndex == null || chosenIndex < 0 || !landmarks[chosenIndex]) {
    return;
  }
  const palm = palmCenter(landmarks[chosenIndex]);
  ctx.beginPath();
  ctx.arc(palm.x * canvas.width, palm.y * canvas.height, 11, 0, Math.PI * 2);
  ctx.strokeStyle = "#ffb020";
  ctx.lineWidth = 3;
  ctx.stroke();
}

function resizePlot(canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width < 10 || height < 10) {
    return null;
  }
  const dpr = window.devicePixelRatio || 1;
  const bitmapWidth = Math.round(width * dpr);
  const bitmapHeight = Math.round(height * dpr);
  if (canvas.width !== bitmapWidth || canvas.height !== bitmapHeight) {
    canvas.width = bitmapWidth;
    canvas.height = bitmapHeight;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width, height };
}

function mapHorizontal(value, width) {
  const pad = 22;
  const t = (value + PLOT_RANGE) / (2 * PLOT_RANGE);
  const clamped = Math.min(1, Math.max(0, t));
  return pad + clamped * (width - pad * 2);
}

function mapVertical(value, height) {
  const pad = 22;
  const t = (value + PLOT_RANGE) / (2 * PLOT_RANGE);
  const clamped = Math.min(1, Math.max(0, t));
  return height - pad - clamped * (height - pad * 2);
}

function drawPlot(canvas, hKey, vKey, hLabel, vLabel) {
  const view = resizePlot(canvas);
  if (!view) {
    return;
  }
  const { ctx, width, height } = view;
  ctx.clearRect(0, 0, width, height);

  const x0 = mapHorizontal(0, width);
  const y0 = mapVertical(0, height);
  const frameLeft = mapHorizontal(-0.5, width);
  const frameRight = mapHorizontal(0.5, width);
  const frameTop = mapVertical(0.5, height);
  const frameBottom = mapVertical(-0.5, height);

  ctx.save();
  ctx.strokeStyle = "#333";
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(frameLeft, frameTop, frameRight - frameLeft, frameBottom - frameTop);
  ctx.setLineDash([]);

  ctx.beginPath();
  ctx.moveTo(22, y0);
  ctx.lineTo(width - 16, y0);
  ctx.moveTo(x0, height - 16);
  ctx.lineTo(x0, 16);
  ctx.strokeStyle = "#555";
  ctx.stroke();

  ctx.fillStyle = "#9a9a9a";
  ctx.font = "11px ui-monospace, Menlo, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(hLabel, width - 28, y0 + 4);
  ctx.fillText(vLabel, x0 + 4, 6);

  const points = trail.map(project);
  points.forEach((point, index) => {
    const live = tracking && index === points.length - 1;
    ctx.beginPath();
    ctx.arc(
      mapHorizontal(point[hKey], width),
      mapVertical(point[vKey], height),
      live ? 6 : 3,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = live
      ? "#ffb020"
      : `rgba(74, 158, 255, ${0.2 + (0.8 * (index + 1)) / points.length})`;
    ctx.fill();
  });
  ctx.restore();
}

function spaceCamera(x, y, z) {
  const cosY = Math.cos(spaceYaw);
  const sinY = Math.sin(spaceYaw);
  const x1 = x * cosY + z * sinY;
  const z1 = -x * sinY + z * cosY;
  const cosP = Math.cos(spacePitch);
  const sinP = Math.sin(spacePitch);
  const y2 = y * cosP - z1 * sinP;
  const z2 = y * sinP + z1 * cosP;
  return { x: x1, y: y2, z: z2 };
}

function spaceScreen(point, width, height) {
  const depth = 8 - point.z;
  const persp = 4.2 / Math.max(0.35, depth);
  const span = Math.min(width, height) * 0.28;
  return {
    x: width / 2 + point.x * persp * span,
    y: height / 2 - point.y * persp * span,
    depth,
  };
}

function spacePoint(x, y, z, width, height) {
  return spaceScreen(spaceCamera(x, y, z), width, height);
}

function boxEdges(range) {
  const corners = [];
  for (let i = 0; i < 8; i++) {
    corners.push([
      i & 4 ? range : -range,
      i & 2 ? range : -range,
      i & 1 ? range : -range,
    ]);
  }
  const edges = [];
  for (let i = 0; i < 8; i++) {
    for (const bit of [1, 2, 4]) {
      const j = i | bit;
      if (j > i) {
        const axis = bit === 4 ? "x" : bit === 2 ? "y" : "z";
        edges.push({ from: corners[i], to: corners[j], axis });
      }
    }
  }
  return edges;
}

function floorLines(range, steps) {
  const lines = [];
  for (let i = 0; i <= steps; i++) {
    const t = -range + (2 * range * i) / steps;
    lines.push([
      [-range, -range, t],
      [range, -range, t],
    ]);
    lines.push([
      [t, -range, -range],
      [t, -range, range],
    ]);
  }
  return lines;
}

function projectSegment(from, to, width, height) {
  const a = spacePoint(from[0], from[1], from[2], width, height);
  const b = spacePoint(to[0], to[1], to[2], width, height);
  return { a, b, depth: (a.depth + b.depth) / 2 };
}

function strokeSegment(ctx, segment, color, width, dash) {
  ctx.beginPath();
  ctx.moveTo(segment.a.x, segment.a.y);
  ctx.lineTo(segment.b.x, segment.b.y);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawSpace() {
  const view = resizePlot(spacePlot);
  if (!view) {
    return;
  }
  const { ctx, width, height } = view;
  ctx.clearRect(0, 0, width, height);

  const farFirst = (segments) =>
    segments.sort((a, b) => b.depth - a.depth);

  farFirst(
    floorLines(PLOT_RANGE, 4).map((line) =>
      projectSegment(line[0], line[1], width, height)
    )
  ).forEach((segment) => {
    strokeSegment(ctx, segment, "#2a2a2a", 1, []);
  });

  const edgeColor = { x: "#3d6ea8", y: "#8a8a8a", z: "#a6843a" };
  farFirst(
    boxEdges(PLOT_RANGE).map((edge) => ({
      ...projectSegment(edge.from, edge.to, width, height),
      axis: edge.axis,
    }))
  ).forEach((segment) => {
    strokeSegment(ctx, segment, edgeColor[segment.axis], 1.25, []);
  });

  farFirst(
    boxEdges(0.5).map((edge) =>
      projectSegment(edge.from, edge.to, width, height)
    )
  ).forEach((segment) => {
    strokeSegment(ctx, segment, "#5a5a5a", 1, [4, 4]);
  });

  const axes = [
    { from: [0, 0, 0], to: [PLOT_RANGE, 0, 0], color: "#4a9eff", label: "+X" },
    { from: [0, 0, 0], to: [0, PLOT_RANGE, 0], color: "#e8e8e8", label: "+Y" },
    { from: [0, 0, 0], to: [0, 0, PLOT_RANGE], color: "#e6b84a", label: "+Z" },
  ];
  for (const axis of axes) {
    strokeSegment(
      ctx,
      projectSegment(axis.from, axis.to, width, height),
      axis.color,
      1.5,
      []
    );
    const tip = spacePoint(axis.to[0], axis.to[1], axis.to[2], width, height);
    ctx.fillStyle = axis.color;
    ctx.font = "11px ui-monospace, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(axis.label, tip.x + 4, tip.y - 2);
  }

  const points = trail.map(project);
  const screenPoints = points.map((point) =>
    spacePoint(point.x, point.y, point.z, width, height)
  );
  if (screenPoints.length > 1) {
    ctx.beginPath();
    screenPoints.forEach((point, index) => {
      if (index === 0) {
        ctx.moveTo(point.x, point.y);
      } else {
        ctx.lineTo(point.x, point.y);
      }
    });
    ctx.strokeStyle = "rgba(74, 158, 255, 0.75)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  screenPoints.forEach((point, index) => {
    const live = tracking && index === screenPoints.length - 1;
    ctx.beginPath();
    ctx.arc(point.x, point.y, live ? 6 : 3, 0, Math.PI * 2);
    ctx.fillStyle = live
      ? "#ffb020"
      : `rgba(74, 158, 255, ${0.25 + (0.75 * (index + 1)) / screenPoints.length})`;
    ctx.fill();
  });

  if (tracking && points.length > 0) {
    const live = points[points.length - 1];
    const drop = projectSegment(
      [live.x, live.y, live.z],
      [live.x, -PLOT_RANGE, live.z],
      width,
      height
    );
    strokeSegment(ctx, drop, "rgba(255, 176, 32, 0.45)", 1, [2, 3]);
    ctx.beginPath();
    ctx.arc(drop.b.x, drop.b.y, 3, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 176, 32, 0.45)";
    ctx.fill();
  }
}

function drawPlots() {
  drawSpace();
  drawPlot(topPlot, "x", "z", "+X", "+Z");
  drawPlot(frontPlot, "x", "y", "+X", "+Y");
}

function bindSpaceOrbit() {
  let drag = null;
  spacePlot.addEventListener("pointerdown", (event) => {
    drag = {
      x: event.clientX,
      y: event.clientY,
      yaw: spaceYaw,
      pitch: spacePitch,
    };
    spacePlot.setPointerCapture(event.pointerId);
  });
  spacePlot.addEventListener("pointermove", (event) => {
    if (!drag) {
      return;
    }
    spaceYaw = drag.yaw + (event.clientX - drag.x) * 0.01;
    const nextPitch = drag.pitch + (event.clientY - drag.y) * 0.01;
    spacePitch = Math.min(1.2, Math.max(-1.2, nextPitch));
    drawPlots();
  });
  const endDrag = () => {
    drag = null;
  };
  spacePlot.addEventListener("pointerup", endDrag);
  spacePlot.addEventListener("pointercancel", endDrag);
}

function publishReadout() {
  if (!tracking || trail.length === 0) {
    xValue.textContent = "—";
    yValue.textContent = "—";
    zValue.textContent = "—";
    return;
  }
  const point = project(trail[trail.length - 1]);
  xValue.textContent = point.x.toFixed(3);
  yValue.textContent = point.y.toFixed(3);
  zValue.textContent = point.z.toFixed(3);
}

function clearReadout(message) {
  tracking = false;
  publishReadout();
  trackStatus.textContent = message;
  drawPlots();
}

function updateFps(now, fresh) {
  if (!fresh) {
    return;
  }
  frameCount += 1;
  if (!fpsTimer) {
    fpsTimer = now;
  }
  const elapsed = now - fpsTimer;
  if (elapsed >= 1000) {
    const fps = Math.round((frameCount * 1000) / elapsed);
    fpsEl.textContent = `FPS: ${fps}`;
    frameCount = 0;
    fpsTimer = now;
  }
}

function detect(slot) {
  const video = slot.video;
  if (video.readyState < 2) {
    return { results: null, fresh: false };
  }
  if (video.currentTime === slot.lastVideoTime && slot.lastResults) {
    return { results: slot.lastResults, fresh: false };
  }
  slot.lastVideoTime = video.currentTime;
  const ts = Math.max(performance.now(), slot.lastTs + 1);
  slot.lastTs = ts;
  slot.lastResults = slot.landmarker.detectForVideo(video, ts);
  return { results: slot.lastResults, fresh: true };
}

function predictLoop() {
  if (!running) {
    return;
  }
  rafId = requestAnimationFrame(predictLoop);

  resizeOverlay(front.video, front.canvas);
  resizeOverlay(side.video, side.canvas);

  let frontHit;
  let sideHit;
  try {
    frontHit = detect(front);
    sideHit = detect(side);
  } catch (err) {
    console.error(err);
    setStatus(`Detection error: ${err.message ?? err}`, true);
    return;
  }

  if (statusEl.classList.contains("error")) {
    setStatus("Cameras running");
  }

  const camerasReady = frontHit.results && sideHit.results;
  const frontHand = findRightHand(frontHit.results);
  const sideHand = matchSideHand(sideHit.results, frontHit.results, frontHand);

  drawHands(front.canvas, frontHit.results, frontHand ? frontHand.index : -1);
  drawHands(side.canvas, sideHit.results, sideHand && frontHand ? sideHand.index : -1);

  if (!camerasReady) {
    tracking = false;
    publishReadout();
    trackStatus.textContent = "Waiting for the right hand…";
  } else if (!frontHand) {
    tracking = false;
    publishReadout();
    trackStatus.textContent = "Right hand not in the front view";
  } else if (!sideHand) {
    tracking = false;
    publishReadout();
    trackStatus.textContent = "No hand in the side view";
  } else {
    const palmFront = palmCenter(frontHand.landmarks);
    const palmSide = palmCenter(sideHand.landmarks);
    if (frontHit.fresh || sideHit.fresh) {
      trail.push({
        frontX: palmFront.x,
        frontY: palmFront.y,
        sideX: palmSide.x,
      });
      if (trail.length > TRAIL_LIMIT) {
        trail.shift();
      }
    }
    lastSidePalm = palmSide;
    tracking = true;
    publishReadout();
    trackStatus.textContent = "Tracking right hand";
  }

  drawPlots();
  updateFps(performance.now(), frontHit.fresh || sideHit.fresh);
}

function cameraName(device, index) {
  const label = device.label?.trim();
  if (!label) {
    return `Camera ${index + 1}`;
  }
  const duplicates = devices.filter((item) => item.label?.trim() === label).length;
  if (duplicates > 1) {
    return `${label} (${index + 1})`;
  }
  return label;
}

function fillSelect(select, preferredId) {
  select.replaceChildren();
  devices.forEach((device, index) => {
    const option = document.createElement("option");
    option.value = device.deviceId;
    option.textContent = cameraName(device, index);
    select.appendChild(option);
  });
  if ([...select.options].some((option) => option.value === preferredId)) {
    select.value = preferredId;
  }
}

function refreshToggle() {
  const distinct =
    frontSelect.value &&
    sideSelect.value &&
    frontSelect.value !== sideSelect.value;
  frontSelect.disabled = running;
  sideSelect.disabled = running;
  if (!modelReady) {
    toggleBtn.disabled = true;
    return;
  }
  if (running) {
    toggleBtn.disabled = false;
    toggleBtn.textContent = "Stop cameras";
    return;
  }
  if (!permissionOk) {
    toggleBtn.disabled = false;
    toggleBtn.textContent = "Allow cameras";
    return;
  }
  toggleBtn.textContent = "Start cameras";
  toggleBtn.disabled = !distinct || devices.length < 2;
}

function setIdleStatus() {
  if (running) {
    return;
  }
  if (!modelReady) {
    setStatus("Loading MediaPipe model…");
    return;
  }
  if (!permissionOk) {
    setStatus("Camera permission is needed to list devices.");
    return;
  }
  if (devices.length === 0) {
    setStatus("No cameras found.");
    return;
  }
  if (devices.length < 2) {
    setStatus("Only one camera found. Plug in a second camera.");
    return;
  }
  if (
    !frontSelect.value ||
    !sideSelect.value ||
    frontSelect.value === sideSelect.value
  ) {
    setStatus("Pick two different cameras.");
    return;
  }
  const cpu = usingCpu ? "GPU unavailable, using CPU. " : "";
  setStatus(`${cpu}Ready — start both cameras`);
}

async function populateDevices() {
  const all = await navigator.mediaDevices.enumerateDevices();
  devices = all.filter((device) => device.kind === "videoinput");
  const frontPref = frontSelect.value || devices[0]?.deviceId || "";
  const sideDefault = devices[1]?.deviceId || devices[0]?.deviceId || "";
  const sidePref = sideSelect.value || sideDefault;
  fillSelect(frontSelect, frontPref);
  fillSelect(sideSelect, sidePref);
  refreshToggle();
  if (!running) {
    setIdleStatus();
  }
}

async function primeCameraLabels() {
  setStatus("Requesting camera permission…");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { width: { ideal: 640 }, height: { ideal: 480 } },
  });
  for (const track of stream.getTracks()) {
    track.stop();
  }
  permissionOk = true;
  await populateDevices();
}

function openStream(deviceId) {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      deviceId: { exact: deviceId },
      width: { ideal: 640 },
      height: { ideal: 480 },
    },
  });
}

function releaseSlot(slot) {
  if (slot.stream) {
    for (const track of slot.stream.getTracks()) {
      track.stop();
    }
    slot.stream = null;
  }
  slot.video.srcObject = null;
  slot.lastResults = null;
  slot.lastVideoTime = -1;
  const ctx = slot.canvas.getContext("2d");
  ctx.clearRect(0, 0, slot.canvas.width, slot.canvas.height);
}

function stopCameras() {
  running = false;
  if (rafId != null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  releaseSlot(front);
  releaseSlot(side);
  trail = [];
  lastSidePalm = null;
  frameCount = 0;
  fpsTimer = 0;
  fpsEl.textContent = "FPS: —";
  clearReadout("Cameras stopped.");
  refreshToggle();
}

async function startCameras() {
  const frontId = frontSelect.value;
  const sideId = sideSelect.value;
  if (!frontId || !sideId || frontId === sideId || !front.landmarker || !side.landmarker) {
    setIdleStatus();
    return;
  }

  toggleBtn.disabled = true;
  try {
    front.stream = await openStream(frontId);
    try {
      side.stream = await openStream(sideId);
    } catch (err) {
      releaseSlot(front);
      throw err;
    }
    front.video.srcObject = front.stream;
    side.video.srcObject = side.stream;
    await Promise.all([front.video.play(), side.video.play()]);
    running = true;
    front.lastVideoTime = -1;
    side.lastVideoTime = -1;
    trail = [];
    lastSidePalm = null;
    tracking = false;
    frameCount = 0;
    fpsTimer = 0;
    refreshToggle();
    setStatus("Cameras running");
    trackStatus.textContent = "Waiting for the right hand…";
    predictLoop();
  } catch (err) {
    console.error(err);
    stopCameras();
    setStatus(`Camera error: ${err.message ?? err}`, true);
  } finally {
    if (!running) {
      refreshToggle();
    } else {
      toggleBtn.disabled = false;
    }
  }
}

async function toggleCameras() {
  if (running) {
    stopCameras();
    setIdleStatus();
    return;
  }
  if (!permissionOk) {
    toggleBtn.disabled = true;
    try {
      await primeCameraLabels();
    } catch (err) {
      console.error(err);
      setStatus(`Camera permission denied: ${err.message ?? err}`, true);
    } finally {
      refreshToggle();
    }
    return;
  }
  await startCameras();
}

function onDepthControl() {
  depthScaleOut.textContent = depthScale().toFixed(2);
  publishReadout();
  drawPlots();
}

async function createLandmarker(vision, delegate) {
  return HandLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: MODEL_URL,
      delegate,
    },
    runningMode: "VIDEO",
    numHands: 2,
  });
}

async function createPair(vision, delegate) {
  const frontLandmarker = await createLandmarker(vision, delegate);
  try {
    const sideLandmarker = await createLandmarker(vision, delegate);
    return [frontLandmarker, sideLandmarker];
  } catch (err) {
    frontLandmarker.close?.();
    throw err;
  }
}

async function loadModel() {
  const vision = await FilesetResolver.forVisionTasks(WASM_ROOT);
  try {
    [front.landmarker, side.landmarker] = await createPair(vision, "GPU");
  } catch (gpuErr) {
    console.warn("GPU HandLandmarker failed, falling back to CPU", gpuErr);
    usingCpu = true;
    [front.landmarker, side.landmarker] = await createPair(vision, "CPU");
  }
}

async function init() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus(
      "getUserMedia is unavailable. Serve this page over http://localhost (not file://).",
      true
    );
    return;
  }

  setStatus("Loading MediaPipe model…");
  bindSpaceOrbit();
  drawPlots();

  const modelPromise = loadModel();
  const cameraPromise = primeCameraLabels().catch((err) => err);

  try {
    await modelPromise;
    modelReady = true;
  } catch (err) {
    console.error(err);
    setStatus(`Init failed: ${err.message ?? err}`, true);
    return;
  }

  const cameraErr = await cameraPromise;
  if (cameraErr) {
    console.error(cameraErr);
    permissionOk = false;
    setStatus(`Camera permission denied: ${cameraErr.message ?? cameraErr}`, true);
  }

  refreshToggle();
  if (!cameraErr) {
    setIdleStatus();
  }

  toggleBtn.addEventListener("click", () => {
    toggleCameras();
  });
  frontSelect.addEventListener("change", () => {
    refreshToggle();
    if (!running) {
      setIdleStatus();
    }
  });
  sideSelect.addEventListener("change", () => {
    refreshToggle();
    if (!running) {
      setIdleStatus();
    }
  });
  flipDepth.addEventListener("change", onDepthControl);
  depthScaleInput.addEventListener("input", onDepthControl);
  navigator.mediaDevices.addEventListener("devicechange", () => {
    if (permissionOk) {
      populateDevices().catch((err) => {
        console.error(err);
      });
    }
  });
  window.addEventListener("resize", drawPlots);
}

init();
