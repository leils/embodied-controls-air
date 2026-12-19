# MediaPipe controller

Webcam controller for five banks of channels. Channel names are editable. When a MIDI output is connected, each value change sends a control change. Banks 1–4 use MIDI channels 1–16, four channels each, on CC 1. Bank 5 reuses MIDI channels 1–4 on CC 2, because MIDI has sixteen channels. Sent messages are listed in the MIDI log.

**Settings** opens a panel from the right: viewer, bank controls, and the gesture tester. Press Escape or **Close** to dismiss it.

**Camera** (in Settings → Viewer) lists video inputs after permission. Pick a device before or while the stream runs; switching devices restarts the camera. The default entry uses the browser’s front-facing (user) camera.

**Color indicators** (in Settings → Viewer) hides the camera picture and shows two rectangles in the same viewer area. The left rectangle tracks your left hand, the right tracks your right hand. **Detected** and **Not detected** set the main fill when a hand is in frame or not. Along the top of each panel, four small segments show index through pinky (thumb ignored): **Finger up** colors a segment when that finger is raised. **Pinch** turns the whole panel yellow while thumb and index are pinched. **Thumbs-up edge** adds a glow when that hand shows a thumbs-up and is not pinching. The camera still runs in the background so recognition keeps working.

## Individual channels

Hands are assigned by MediaPipe handedness (your left vs right), not by where they sit in the frame, so crossing the middle of the preview does not swap sides. Your left hand still appears on the left in the mirrored preview.

| Hand | Gesture | Result |
| --- | --- | --- |
| Left | 1, 2, 3, or 4 fingers up | Select that channel. The others clear. |
| Left | Closed fist | Clear every channel. |
| Left | Open palm, or hand leaves the frame | Keep the current selection. |
| Right | Index fingertip motion | Nudge the selected channel from its current value. Raise the finger to increase, lower to decrease, hold still to leave it alone. Absolute height is ignored, so selecting a channel does not jump the slider. |
| Right | Closed fist, thumbs up, or thumbs down | Freeze the value. Tracking resumes a few frames after the hand opens, so uncurling the fingers does not raise it. |

**Settings** (in the Settings panel, shared with Bank channels):

| Setting | Meaning |
| --- | --- |
| Strength | How many steps the value moves per 1.0 of frame height traveled |
| Min / Max | Clamp for every channel (0–127) |
| Deadzone | How much index motion is ignored before the value changes |

Y moves only while the right hand is pinching. Releasing the pinch holds the value.

Finger count uses the index, middle, ring, and pinky. The thumb is ignored. A pose must hold for a few frames before the selection changes. Slider values stay where they are when a channel is deselected.

## Bank channels

Five banks of four channels. Banks 1–4 send on MIDI 1–16 (CC 1). Bank 5 sends on MIDI 1–4 (CC 2). Inactive banks collapse to a header. The active bank is outlined, and the other bank is dimmed. Default names are **X**, **Z** (on a square **X–Z pad**, starting at 64), **Y**, and **Scale**; the pad shows dot position and a numeric readout, and Channel Y uses a slider. Fist left-right moves the dot horizontally, fist size moves it vertically, and fist up-down moves the Y slider. Under that, a 3D space view shows X, Y, and Z together, looking slightly down. On screen, X is left–right, Y is up–down, and +Z goes away from you. Drag the view to orbit. **Scale** uses a small isometric-style cube graphic (starts at 64); its size follows the value.

**Playing.** While a bank is active, the **right hand** picks the control. The left hand is not used for X, Y, or Z (only both-hand pinch for Scale, and bank selection uses the left hand as before). Gestures are debounced briefly so a quick pose change does not flicker between modes. Priority: both pinch, then right fist.

| Right hand | Channels | Control |
| --- | --- | --- |
| Closed fist | X, Y, Z | **Wrist** left-right moves X, and up raises Y. **Fist size** moves Z: closer to the camera looks larger and raises Z. Relative to values at fist grab, with **XY strength**, **Z strength**, and **Deadzone**. The wrist and fist size are smoothed before they move the values, and Z is smoothed more because size jitters more. A right-hand pinch does not move Y. |
| Both hands pinching | Scale | **Index-tip distance** between hands (**Scale strength**) |

Values stay where they are when you release a grab. Only the **active** bank receives updates.

**Settings** (Banks):

| Setting | Meaning |
| --- | --- |
| XY strength | Percent. 100% means a full frame of right-wrist travel carries X or Y from 0 to 127. Default 200% |
| Z strength | Percent. 100% means the fist looking twice as large as at the grab carries Z by 127. Default 200% |
| Y strength | Percent. Used by Spacing and the finger-pose sliders. 100% means a full frame of index travel carries that slider from 0 to 127. Default 200% |
| Scale strength | Percent. 100% means a full frame of gap between the pinched index fingertips carries Scale from 0 to 127. Default 200% |
| Deadzone | Wrist travel from the fist grab, fist-size change, and frame-to-frame index motion for Spacing and finger poses, ignored below this fraction of the frame |

X, Y, Z, and Scale stay between 0 and 127 and start at 64. Turning the fist edge-on makes it look smaller, so Z can fall even when the fist did not move away. Viewer colors, the color-indicator toggle, and these bank settings are stored in the browser’s local storage.

**Choosing a bank.** Give a thumbs up with both hands at once to enter bank choice. The pose holds for a few frames, and holding it does not toggle again until either thumb drops. The selected channel clears, the right hand stops changing values, and every bank collapses to its header, in a muted blue, while waiting for a choice. Raise 1, 2, 3, or 4 fingers on the left hand to pick banks 1–4. An open palm picks bank 5. The picked bank turns bright blue with a dashed outline. Both thumbs up again locks into it. Locking without picking keeps the current bank. After locking, no channel is selected and every value stays where it was.

## Pinch

One slider. It moves only while both hands pinch thumb to index.

The grab starts at the current value. Moving the index fingers farther apart raises it, and moving them closer lowers it. Vertical position does not matter. **Strength** is how many slider steps you get per 1.0 of frame distance (index tips at opposite edges of the frame are about 1.0 apart). Releasing either pinch holds the value.

**Strength** and **Two channels** are in the Settings panel. **Two channels** is on by default: two channel checkboxes and sliders instead of the single slider. Uncheck it to use one slider.

| Gesture | Result |
| --- | --- |
| Left hand, 1 or 2 fingers up | Select that channel and stick to it. |
| Both hands closed into fists | Clear the selected channel. Slider values stay put. |
| Both hands pinching | Move the selected channel by the index-finger distance, using the same strength. |

## Gesture tester

Lives in the Settings panel. Check **Run tester** to start it. While it runs, hand input goes to the tester instead of the current mode, so no MIDI is sent. Closing the Settings panel stops the tester. It keeps a log of completed gestures. The line under the video shows the live pose: both fists, both open, palms together, a thumb on either hand, or need both hands.

**Closed twice.** Both hands close into fists, both open, then both close into fists again. The second close has to finish within 1 second of the first. Each step holds for a few frames. A hand leaving the frame starts the sequence over. Holding the second fist does not log again until both hands open.

**Palms together.** Both palms flat against each other, like prayer or a clap that stays closed. It logs once, then waits until the hands separate.

**Thumbs up / Thumbs down.** Either hand, using MediaPipe's built-in `Thumb_Up` and `Thumb_Down` gestures. Each hand logs separately, for example `Thumbs up (left)`. The pose holds for a few frames before it logs, and holding it does not log again. Drop the thumb or switch direction to log the next one.

## Run locally

```bash
cd mediapipe_controller
python3 -m http.server 8080
```

Open [http://localhost:8080](http://localhost:8080) and start the camera. Use Chrome or Edge. `file://` will not get camera access.
