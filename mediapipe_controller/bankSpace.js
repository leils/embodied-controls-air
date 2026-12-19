/** Slightly top-down XYZ view. +X right, +Y up, +Z away from the viewer. */

const PLOT_RANGE = 1.6;
const views = new WeakMap();

function viewState(canvas) {
  let state = views.get(canvas);
  if (!state) {
    state = { yaw: 0, pitch: 0.32, drag: null };
    views.set(canvas, state);
    bindOrbit(canvas, state);
  }
  return state;
}

function channelToSpace(value) {
  return (Number(value) - 64) / 64;
}

function resizeCanvas(canvas) {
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

function spaceCamera(state, x, y, z) {
  // Flip Z so +Z recedes from the viewer.
  z = -z;
  const cosY = Math.cos(state.yaw);
  const sinY = Math.sin(state.yaw);
  const x1 = x * cosY + z * sinY;
  const z1 = -x * sinY + z * cosY;
  const cosP = Math.cos(state.pitch);
  const sinP = Math.sin(state.pitch);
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

function spacePoint(state, x, y, z, width, height) {
  return spaceScreen(spaceCamera(state, x, y, z), width, height);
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

function projectSegment(state, from, to, width, height) {
  const a = spacePoint(state, from[0], from[1], from[2], width, height);
  const b = spacePoint(state, to[0], to[1], to[2], width, height);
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

function bindOrbit(canvas, state) {
  canvas.addEventListener("pointerdown", (event) => {
    state.drag = {
      x: event.clientX,
      y: event.clientY,
      yaw: state.yaw,
      pitch: state.pitch,
    };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!state.drag) {
      return;
    }
    state.yaw = state.drag.yaw + (event.clientX - state.drag.x) * 0.01;
    const nextPitch = state.drag.pitch + (event.clientY - state.drag.y) * 0.01;
    state.pitch = Math.min(1.2, Math.max(-1.2, nextPitch));
    const bank = canvas.closest("[data-bank]");
    if (bank) {
      drawBankSpace(bank);
    }
  });
  const endDrag = () => {
    state.drag = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
}

function readChannels(bank) {
  const x = Number(bank.querySelector('[data-xy-out="1"]')?.textContent);
  const z = Number(bank.querySelector('[data-xy-out="2"]')?.textContent);
  const y = Number(bank.querySelector('.channel-y output')?.textContent);
  return {
    x: channelToSpace(Number.isFinite(x) ? x : 64),
    y: channelToSpace(Number.isFinite(y) ? y : 64),
    z: channelToSpace(Number.isFinite(z) ? z : 64),
  };
}

export function drawBankSpace(bank, { mapping = false } = {}) {
  const figure = bank?.querySelector(".bank-xyz-view");
  const canvas = figure?.querySelector("canvas");
  if (!figure || !canvas) {
    return;
  }
  figure.classList.toggle("active-mapping", mapping);
  const view = resizeCanvas(canvas);
  if (!view) {
    return;
  }
  const state = viewState(canvas);
  const { ctx, width, height } = view;
  ctx.clearRect(0, 0, width, height);

  const farFirst = (segments) => segments.sort((a, b) => b.depth - a.depth);

  farFirst(
    floorLines(PLOT_RANGE, 4).map((line) =>
      projectSegment(state, line[0], line[1], width, height)
    )
  ).forEach((segment) => {
    strokeSegment(ctx, segment, "#2a2a2a", 1, []);
  });

  const edgeColor = { x: "#3d6ea8", y: "#8a8a8a", z: "#a6843a" };
  farFirst(
    boxEdges(PLOT_RANGE).map((edge) => ({
      ...projectSegment(state, edge.from, edge.to, width, height),
      axis: edge.axis,
    }))
  ).forEach((segment) => {
    strokeSegment(ctx, segment, edgeColor[segment.axis], 1.25, []);
  });

  farFirst(
    boxEdges(1).map((edge) => projectSegment(state, edge.from, edge.to, width, height))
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
      projectSegment(state, axis.from, axis.to, width, height),
      axis.color,
      1.5,
      []
    );
    const tip = spacePoint(state, axis.to[0], axis.to[1], axis.to[2], width, height);
    ctx.fillStyle = axis.color;
    ctx.font = "11px ui-monospace, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(axis.label, tip.x + 4, tip.y - 2);
  }

  const point = readChannels(bank);
  const screen = spacePoint(state, point.x, point.y, point.z, width, height);
  const drop = projectSegment(
    state,
    [point.x, point.y, point.z],
    [point.x, -PLOT_RANGE, point.z],
    width,
    height
  );
  strokeSegment(ctx, drop, "rgba(255, 176, 32, 0.45)", 1, [2, 3]);
  ctx.beginPath();
  ctx.arc(drop.b.x, drop.b.y, 3, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 176, 32, 0.45)";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(screen.x, screen.y, 6, 0, Math.PI * 2);
  ctx.fillStyle = mapping ? "#ffb020" : "#4a9eff";
  ctx.fill();
}

export function drawAllBankSpaces() {
  document.querySelectorAll("[data-bank]").forEach((bank) => {
    const mapping = bank.querySelector(".bank-xyz-view")?.classList.contains("active-mapping");
    drawBankSpace(bank, { mapping: Boolean(mapping) });
  });
}
