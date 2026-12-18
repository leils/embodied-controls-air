# Right hand 3D

Browser test: two webcams at 90 degrees locate the right hand in a normalized 3D space. No MIDI.

- **Front camera:** the person faces it.
- **Side camera:** looking at the person’s side. Horizontal position in that image is forward/back.

The page cannot check the angle. X and Z are independent only when the cameras are actually orthogonal.

Runs entirely in the browser. No app backend. Models and WASM load from a CDN.

## Run locally

Browsers block webcam (and often WASM) on `file://`. Serve this folder over localhost:

```bash
cd hand_3d
python3 -m http.server 8080
```

Open [http://localhost:8080](http://localhost:8080). Allow camera access so the device names can load, pick the front and side cameras, then click **Start cameras**.

Requires a modern Chromium/Firefox/Safari build with WebGL (GPU delegate) and `getUserMedia`. Both cameras are requested at 640×480.

## Stack

| Piece | Choice |
| --- | --- |
| UI | Plain HTML / CSS / JS |
| Library | `@mediapipe/tasks-vision@0.10.18` (jsDelivr) |
| Task | Hand Landmarker (`VIDEO` mode, up to 2 hands, one instance per camera) |
| Cameras | `navigator.mediaDevices.getUserMedia` |

## Coordinate frame

Units are normalized image position, centered on each frame, not centimeters. About −0.5 to 0.5 before depth scale.

The tracked point is the palm center: the mean of the wrist and the four knuckle bases (landmarks 0, 5, 9, 13, 17).

| Axis | Meaning | Source |
| --- | --- | --- |
| **+X** | Person’s right | Front camera. Unmirrored, that hand sits on the left, so `X = 0.5 − frontPalmX`. |
| **+Y** | Up | Front camera only: `Y = 0.5 − frontPalmY`. |
| **+Z** | Toward the front camera | Side camera horizontal: `Z = (sidePalmX − 0.5) × depthSign × depthScale`. |

The front preview is mirrored so it feels like a mirror. The side preview is not. X is computed from the unmirrored front landmark, then flipped so the person’s right is positive.

**Flip depth** swaps which way of the side image is toward the front camera. **Depth scale** (default 1) stretches Z when the side camera is closer or farther than the front one. The dashed square on each plot is the unscaled frame, ±0.5.

Height always comes from the front camera. The side camera is often framed higher or lower, so its image Y is not compared to the front image Y and does not move the point up or down.

## Hand matching

- **Front:** the hand MediaPipe labels `Right` (the person’s right hand). Its palm height is Y.
- **Side:** profile view makes handedness unreliable. One visible hand is used for depth. Two visible hands: if the front view also sees the other hand, the side hand with the same vertical order is used (the higher hand in front is the higher hand from the side). A constant height offset between the cameras does not change that choice. If the front view shows only the right hand, the side hand that continues from the previous frame is kept.

## What you see

- Front and side video with the hand skeleton. The hand used for X/Y/Z is brighter, with an orange mark on the palm point.
- Live X, Y, Z readout.
- A 3D space view looking slightly down along Z. On screen, X is left–right, Y is up–down, and +Z comes toward you (toward the front camera). The near face of the box is the larger one. Drag to orbit. The drop line shows height above the floor.
- Top view (X horizontal, Z vertical) and front view (X horizontal, Y vertical).
- Status line and approximate FPS. FPS counts frames where at least one camera delivered a new image.

## Empty states

- Only one camera is connected: start stays disabled until a second camera is plugged in.
- Right hand missing from the front view.
- No hand in the side view.

The cameras are not genlocked. Both are read in the same animation frame, so the point is from one wall-clock moment, but the two exposures are not simultaneous.

## Files

- `index.html` — layout, device selects, readout, plots
- `styles.css` — styling
- `app.js` — camera loop, two landmarkers, match, fuse, draw

## Notes

- First load downloads WASM and the hand landmarker model; later loads are usually cached.
- If GPU init fails, the page retries on CPU and says so in the status line.
- Opening via `file://` will typically fail camera permission — use the local HTTP server above.
