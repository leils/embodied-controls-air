# Index size distance test

Browser test for a two-hand control: each hand shows **only** an index finger. When both poses lock, the page records each index finger’s apparent length (MCP to tip, in pixels). The control value (0–127) follows **signed** size difference, not absolute gap—so the value does not bounce back up when the nearer hand swaps after crossing.

## Signal

Signed difference (closer hand looks longer):

`d = sizeLeft − sizeRight`

At lock: `d₀ = sizeLeft0 − sizeRight0`, plus a mode:

| Mode | When | While tracking |
| --- | --- | --- |
| **Equal start** | `\|d₀\|` below threshold | `value = origin + strength × (‖d‖ − ‖d₀‖) / frameHeight` — diverging sizes **raise** the value |
| **Unequal start** | `\|d₀\|` at or above threshold | `value = origin − strength × (d₀ − d) / frameHeight` — moving toward equal size or **crossing** (opposite hand closer) **lowers** the value; diverging further on the same side can raise it |

Equal-start threshold: `max(6 px, 6% × average finger length at lock)`.

Releasing the pose holds the last value. The next lock picks a fresh mode from the new `d₀` and continues from that held value.

### Why not `|sizeLeft − sizeRight|`?

Absolute gap is lowest when sizes match, then grows again after hands cross—so the control **swings** (drops at equality, rises after swap). Signed `d` with unequal-start uses `(d₀ − d)`, which keeps lowering through convergence and crossover.

## Run locally

```bash
cd distance_test
python3 -m http.server 8080
```

Open [http://localhost:8080](http://localhost:8080), allow camera access, click **Start camera**.

Requires a modern browser with WebGL (GPU delegate) and `getUserMedia`. Do not open via `file://`.

## Stack

| Piece | Choice |
| --- | --- |
| UI | Plain HTML / CSS / JS |
| Library | `@mediapipe/tasks-vision@0.10.18` (jsDelivr) |
| Task | Gesture Recognizer (`VIDEO` mode, 2 hands) |

## Settings

| Control | Meaning |
| --- | --- |
| Strength (%) | Same idea as the main controller: 100% ≈ one full frame of normalized control delta maps to 0–127. Default 200%. |
| Deadzone | Ignores small normalized control changes after lock. |

## Files

- `index.html` — layout and readout
- `styles.css` — styling
- `app.js` — camera loop, pose detection, signed size control

## Notes

- Distance is inferred from **image size**, not MediaPipe `z`. Pointing a finger straight at the camera shortens it (foreshortening).
- Pose uses lax landmark geometry: index counts as extended from MCP-chain length (works when the finger is horizontal or tilted), and other digits must be **clearly** raised to break index-only—not the built-in `Pointing_Up` label.
- If GPU init fails, change `delegate: "GPU"` to `"CPU"` in `app.js`.