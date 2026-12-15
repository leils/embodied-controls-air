# Object demo

Maps both hands (index finger only) to a cube’s **Y axis**: left index → top, right index → bottom. Span between fingertips drives **Y scale** and **orientation**.

## Run

From the **repo root** (so `../mediapipe_controller/vision.js` resolves):

```bash
python3 -m http.server 8080
```

Open [http://localhost:8080/object_demo/](http://localhost:8080/object_demo/).

## Control

1. Start the camera.
2. Raise **only** the index finger on **both** hands (middle, ring, pinky down). Hold ~4 frames to latch.
3. Move the index tips: distance and direction between them change cube Y scale and rotation. Green handles mark the Y endpoints while live.

Releasing the index-only pose stops updates; the cube keeps the last pose until you drop both hands or restart the camera.