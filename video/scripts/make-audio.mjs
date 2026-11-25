// Generates the video's audio into public/audio/ and src/audio.json (durations in seconds).
// Voices use macOS `say`; sound effects and the background pad are synthesized with ffmpeg.
// Usage: node scripts/make-audio.mjs   (macOS, ffmpeg on PATH)
import { execFileSync } from "child_process";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";

const OUT = fileURLToPath(new URL("../public/audio/", import.meta.url));
const JSON_OUT = fileURLToPath(new URL("../src/audio.json", import.meta.url));
mkdirSync(OUT, { recursive: true });

const TOWER = "Samantha";
const ENGINEER = "Daniel";

// Spoken text, written for the ear. The on-screen text is in src/data.ts.
const LINES = {
  alert: [TOWER, 200, "Heads up: checkout errors jumped to ten percent, right after deploy 482 to payments A P I. I've started four investigators."],
  ask: [ENGINEER, 175, "Logs, what are you seeing?"],
  reply: [TOWER, 200, "Payments A P I is timing out waiting for database connections. The pool dropped from fifty to five, right after deploy 482."],
};

const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
const dur = (f) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
const out = {};

for (const [id, [voice, rate, text]] of Object.entries(LINES)) {
  const aiff = `${OUT}${id}.aiff`;
  execFileSync("say", ["-v", voice, "-r", String(rate), "-o", aiff, text]);
  // light compression and loudness normalization so the voices sit above the music
  ff("-i", aiff, "-af", "highpass=f=90,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,loudnorm=I=-16:TP=-1.5", "-ar", "48000", `${OUT}${id}.wav`);
  rmSync(aiff);
  out[id] = dur(`${OUT}${id}.wav`);
}

// Alert chime: two rising tones.
ff("-f", "lavfi", "-i", "sine=f=880:d=0.18", "-f", "lavfi", "-i", "sine=f=1318.5:d=0.35",
  "-filter_complex", "[0]afade=t=out:st=0.08:d=0.1[a];[1]afade=t=out:st=0.1:d=0.25,adelay=170|170[b];[a][b]amix=inputs=2:normalize=0,volume=0.5,aecho=0.8:0.6:120:0.25",
  "-ar", "48000", "-ac", "2", `${OUT}chime.wav`);
// UI click: a very short filtered noise tick.
ff("-f", "lavfi", "-i", "anoisesrc=d=0.04:c=white:a=0.6", "-af", "highpass=f=1800,lowpass=f=6000,afade=t=out:st=0.005:d=0.035", "-ar", "48000", "-ac", "2", `${OUT}click.wav`);
// Soft pop for findings and votes landing.
ff("-f", "lavfi", "-i", "sine=f=660:d=0.09", "-af", "afade=t=in:d=0.005,afade=t=out:st=0.02:d=0.07,volume=0.35", "-ar", "48000", "-ac", "2", `${OUT}pop.wav`);
// Success: a major arpeggio.
ff("-f", "lavfi", "-i", "sine=f=523.25:d=0.5", "-f", "lavfi", "-i", "sine=f=659.25:d=0.5", "-f", "lavfi", "-i", "sine=f=783.99:d=0.7",
  "-filter_complex", "[0]afade=t=out:st=0.1:d=0.4[a];[1]afade=t=out:st=0.1:d=0.4,adelay=110|110[b];[2]afade=t=out:st=0.2:d=0.5,adelay=220|220[c];[a][b][c]amix=inputs=3:normalize=0,volume=0.35,aecho=0.8:0.6:90:0.2",
  "-ar", "48000", "-ac", "2", `${OUT}success.wav`);
// Background pad: a slow Am–F–C–G progression of soft sine chords, 8 s per chord, looped by the video.
const chords = [[220, 261.63, 329.63], [174.61, 220, 261.63], [196, 261.63, 329.63], [196, 246.94, 293.66]];
const inputs = [], filters = [];
chords.forEach((c, ci) => c.forEach((f, ni) => {
  inputs.push("-f", "lavfi", "-i", `sine=f=${f}:d=8`);
  const i = ci * 3 + ni;
  filters.push(`[${i}]volume=0.5,afade=t=in:d=2,afade=t=out:st=6:d=2,adelay=${ci * 8000}|${ci * 8000}[n${i}]`);
}));
const n = chords.length * 3;
filters.push(`${Array.from({ length: n }, (_, i) => `[n${i}]`).join("")}amix=inputs=${n}:normalize=0,lowpass=f=1400,aecho=0.8:0.7:400|700:0.3|0.2,volume=0.9[out]`);
ff(...inputs, "-filter_complex", filters.join(";"), "-map", "[out]", "-t", "32", "-ar", "48000", "-ac", "2", `${OUT}pad.wav`);

writeFileSync(JSON_OUT, JSON.stringify(out, null, 2) + "\n");
console.log(out);
