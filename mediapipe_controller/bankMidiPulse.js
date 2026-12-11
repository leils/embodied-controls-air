import { pulseMidi } from "./midi.js";

function midiLabelFor(channel) {
  if (channel.number <= 2 && channel.xyBlock) {
    return channel.xyBlock.querySelector(`[data-midi-for="${channel.number}"]`);
  }
  return channel.row?.querySelector(".midi-ch");
}

function flashMidiLabel(label) {
  label.classList.remove("midi-pulse-flash");
  void label.offsetWidth;
  label.classList.add("midi-pulse-flash");
  label.addEventListener(
    "animationend",
    () => {
      label.classList.remove("midi-pulse-flash");
    },
    { once: true }
  );
}

/** Double-click a MIDI label to ping that channel on the wire. */
export function mountMidiRegistrationPulses(channels) {
  for (const channel of channels) {
    const label = midiLabelFor(channel);
    if (!label || label.dataset.pulseBound === "1") {
      continue;
    }
    label.dataset.pulseBound = "1";
    label.classList.add("midi-pulse");
    label.title = "Double-click to send a MIDI ping (+2, then back)";
    label.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      flashMidiLabel(label);
      pulseMidi(channel);
    });
  }
}