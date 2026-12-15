import {
  INDEX_TIP,
  assignHands,
  createRecognizer,
  drawHands,
  fingerFlags,
  isClosedFist,
  readHands,
} from "../mediapipe_controller/vision.js";

const INDEX_ONLY_HOLD = 4;

const video = document.getElementById("webcam");
const toggleBtn = document.getElementById("toggleCamera");
const statusEl = document.getElementById("status");
const readoutEl = document.getElementById("readout");
const objectScene = document.getElementById("objectScene");
const objectPivot = document.getElementById("objectPivot");
const cube = document.getElementById("cube");
const yHandleTop = document.getElementById("yHandleTop");
const yHandleBottom = document.getElementById("yHandleBottom");
const metricActive = document.getElementById("metricActive");
const metricSpan = document.getElementById("metricSpan");
const metricYaw = document.getElementById("metricYaw");
const metricPitch = document.getElementById("metricPitch");

const BASE_CUBE = 88;
const MIN_Y_SCALE = 0.25;
const MAX_Y_SCALE = 2.4;

let recognizer = null;
let cameraRunning = false;
let stream = null;
let rafId = null;
let lastVideoTime = -1;
let indexOnlyFrames = 0;
let releaseFrames = 0;
let controlLatched = false;

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
}

function indexOnlyPose(hand) {
  if (!hand || isClosedFist(hand)) {
    return false;
  }
  const flags = fingerFlags(hand.landmarks);
  return flags[0] && !flags[1] && !flags[2] && !flags[3];
}

function mirroredTip(landmarks) {
  const tip = landmarks[INDEX_TIP];
  return {
    x: 1 - tip.x,
    y: 1 - tip.y,
    z: tip.z ?? 0,
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function setIdleObject() {
  objectScene.classList.add("inactive");
  controlLatched = false;
  indexOnlyFrames = 0;
  objectPivot.style.transform = "rotateX(-18deg) rotateY(28deg)";
  cube.style.transform = `scale3d(1, 1, 1)`;
  yHandleTop.style.transform = `translate3d(0, ${-BASE_CUBE * 0.55}px, 0)`;
  yHandleBottom.style.transform = `translate3d(0, ${BASE_CUBE * 0.55}px, 0)`;
  metricActive.textContent = "off";
  metricSpan.textContent = "—";
  metricYaw.textContent = "—";
  metricPitch.textContent = "—";
}

function applyObjectFromHands(left, right) {
  const ready = Boolean(left && right && indexOnlyPose(left) && indexOnlyPose(right));

  if (!controlLatched) {
    if (!ready) {
      indexOnlyFrames = 0;
      setIdleObject();
      readoutEl.textContent = "Raise only the index finger on each hand to start.";
      return;
    }
    indexOnlyFrames += 1;
    if (indexOnlyFrames < INDEX_ONLY_HOLD) {
      readoutEl.textContent = `Hold index-only on both hands (${indexOnlyFrames}/${INDEX_ONLY_HOLD})…`;
      return;
    }
    controlLatched = true;
    releaseFrames = 0;
  }

  if (!ready) {
    releaseFrames += 1;
    if (releaseFrames >= INDEX_ONLY_HOLD) {
      setIdleObject();
      readoutEl.textContent = "Control released — index-only on both hands to restart.";
      return;
    }
    metricActive.textContent = "hold";
    readoutEl.textContent = "Hold pose or release to reset…";
    return;
  }

  releaseFrames = 0;
  objectScene.classList.remove("inactive");

  const top = mirroredTip(left.landmarks);
  const bottom = mirroredTip(right.landmarks);

  const dx = top.x - bottom.x;
  const dy = top.y - bottom.y;
  const dz = top.z - bottom.z;
  const span = Math.hypot(dx, dy, dz);
  const yScale = clamp(span / 0.35, MIN_Y_SCALE, MAX_Y_SCALE);
  const yaw = Math.atan2(dx, dz) * (180 / Math.PI);
  const pitch = Math.atan2(dy, Math.hypot(dx, dz)) * (180 / Math.PI);
  const roll = Math.atan2(dx, dy) * (180 / Math.PI);

  const midX = (top.x + bottom.x) / 2;
  const midY = (top.y + bottom.y) / 2;
  const sceneRect = objectScene.getBoundingClientRect();
  const pxX = (midX - 0.5) * sceneRect.width * 0.55;
  const pxY = (0.5 - midY) * sceneRect.height * 0.55;

  const halfY = (BASE_CUBE * yScale) / 2;
  yHandleTop.style.transform = `translate3d(${pxX}px, ${pxY - halfY}px, 0)`;
  yHandleBottom.style.transform = `translate3d(${pxX}px, ${pxY + halfY}px, 0)`;

  objectPivot.style.transform = `
    translate3d(${pxX}px, ${pxY}px, 0)
    rotateZ(${roll}deg)
    rotateY(${yaw}deg)
    rotateX(${-pitch}deg)
  `;
  cube.style.transform = `scale3d(1, ${yScale}, 1)`;

  metricActive.textContent = ready ? "live" : "hold";
  metricSpan.textContent = span.toFixed(3);
  metricYaw.textContent = `${yaw.toFixed(0)}°`;
  metricPitch.textContent = `${pitch.toFixed(0)}°`;
  readoutEl.textContent = `Left index → Y top · Right index → Y bottom · span ${span.toFixed(2)} · scale Y ${yScale.toFixed(2)}`;
}

function predictLoop() {
  if (!cameraRunning) {
    return;
  }
  rafId = requestAnimationFrame(predictLoop);
  if (video.readyState < 2 || video.currentTime === lastVideoTime) {
    return;
  }
  lastVideoTime = video.currentTime;

  const { results, hands } = readHands(recognizer, video);
  const { left, right } = assignHands(hands);
  drawHands(results, hands, null);
  applyObjectFromHands(left, right);
}

function stopCameraTracks() {
  if (stream) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    stream = null;
  }
}

async function toggleCamera() {
  toggleBtn.disabled = true;
  try {
    if (cameraRunning) {
      cameraRunning = false;
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      stopCameraTracks();
      video.srcObject = null;
      toggleBtn.textContent = "Start camera";
      setStatus("Camera stopped");
      setIdleObject();
      readoutEl.textContent = "Camera stopped.";
    } else {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
      cameraRunning = true;
      lastVideoTime = -1;
      toggleBtn.textContent = "Stop camera";
      setStatus("Camera running");
      predictLoop();
    }
  } catch (err) {
    console.error(err);
    setStatus(`Camera error: ${err.message ?? err}`, true);
  } finally {
    toggleBtn.disabled = false;
  }
}

async function init() {
  setIdleObject();
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Serve over http://localhost (not file://).");
    }
    recognizer = await createRecognizer();
    setStatus("Model ready — start the camera");
    toggleBtn.disabled = false;
    toggleBtn.addEventListener("click", toggleCamera);
  } catch (err) {
    console.error(err);
    setStatus(`Init failed: ${err.message ?? err}`, true);
  }
}

init();