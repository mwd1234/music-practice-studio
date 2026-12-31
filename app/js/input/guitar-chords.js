// Identify one open chord per strum, independently of the requested lesson.
// The recognizer sees only transient microphone frames, never the page.
import { guitarPitch, lessons, STRING_COUNT } from '../music/guitar.js';
import { micPollMs, missedMicFrames } from './chords.js';
import { createSpectrum } from './spectrum.js';
import { createStrokeReader } from './guitar-stroke.js';
import { classifyStroke } from './guitar-calibration.js';
import { chordSignature } from './guitar-feedback.js';

const poll = micPollMs / 1000;
// Bound recovery and the scoring lane's wait for a stalled microphone.
// Allow the 400 ms chord recheck plus up to 300 ms of delayed input.
export const maxStrumDelay = 0.70;

const lowE = guitarPitch(STRING_COUNT);
const openA = guitarPitch(STRING_COUNT - 1);
const shapes = lessons.filter(lesson => lesson.chord).map(({ chord, steps }) => {
  const notes = steps.map(step => guitarPitch(step.string, step.fret)).sort((a, b) => a - b);
  // Doublings share harmonics. Require the lowest instance of each distinct
  // chord tone, so the overtones of a lone bass string can't make a chord.
  const tones = notes.filter((m, i) => notes.findIndex(n => n % 12 === m % 12) === i);
  const partials = new Set(notes.flatMap(m => [m, m + 12, m + 19, m + 24, m + 28]));
  return { chord, notes, bass: notes[0], tones, partials };
});

function identify(levels, top, prior, previous) {
  // Near low E the short FFT can split a peak between neighboring bins.
  // Only combine them when harmonics also support that fundamental.
  const lowString = levels[lowE + 12] > top * 0.12 &&
    (levels[lowE + 19] > top * 0.13 || levels[lowE + 28] > top * 0.09) &&
    levels[lowE - 1] + levels[lowE] + levels[lowE + 1] > top * 0.035;
  // At eighth-note spacing, the chord from two strokes ago can still ring.
  // Discount all energy already present just before this attack.
  const fresh = m => levels[m] - 0.65 * prior[m];
  let best = null, confidence = 0;
  for (const shape of shapes) {
    const { bass, tones, partials } = shape;
    // A fading bass from an older chord cannot establish a switch back to it.
    // A bass shared with the previous shape can continue to ring.
    if (previous && !previous.partials.has(bass) && fresh(bass) < 0) continue;
    // A weak fundamental can be backed by its second or third partial. Never
    // infer a missing third just because the root and fifth are loud.
    if (!tones.every(m => levels[m] > top * 0.055 || (m === lowE && lowString) ||
      (levels[m] > top * 0.025 && Math.max(levels[m + 12], levels[m + 19]) > top * 0.13))) continue;
    let conflict = false;
    for (let m = 36; m < 72; m++) {
      if (partials.has(m)) continue;
      // Guitar body resonance can be louder than the low strings. Between
      // open strings, look for supporting harmonics before calling it a note.
      // Keep the stricter check on an accidentally strummed open E or A.
      if (m < openA && m !== lowE &&
        (levels[m + 12] < top * 0.10 || levels[m + 19] < top * 0.06)) continue;
      if ((m === lowE && lowString && fresh(m) >= 0) || fresh(m) > top * (m < bass ? 0.08 : 0.32)) {
        conflict = true;
        break;
      }
    }
    if (conflict) continue;
    // Rank by energy added in the defining tones, including octave
    // doublings. A lingering minor third shouldn't mask a new major one.
    let score = 0, freshCount = 0;
    for (const m of tones) {
      const added = Math.max(0, fresh(m), fresh(m + 12));
      score += added;
      if (added > top * 0.055) freshCount++;
    }
    if (freshCount < 2) continue;
    if (score > confidence) {
      confidence = score;
      best = shape;
    }
  }
  return best;
}

/**
 * @param {number} sampleRate
 * @param {import('./guitar-calibration.js').StrokeProfile|null} [profile]
 * @param {boolean} [feedback] Collect measurements for explicit Free play corrections.
 */
export function createStrumRecognizer(sampleRate, profile = null, feedback = false) {
  const spectrum = createSpectrum(sampleRate);
  const stroke = createStrokeReader(sampleRate);
  const width = Math.round(sampleRate * 0.02);
  // The 112 ms FFT window rounds to a whole downsampling stride.
  const windowSize = Math.ceil(sampleRate * 0.113);
  const maxHop = Math.round(sampleRate * 0.036);
  let tail = null;
  const prior = new Float32Array(130);
  const levels = new Float32Array(130);
  let pendingTop = 0, earlierBright = 0;
  let previous = null;
  let last = null, peak = 0, brightPeak = 0, onset = -Infinity, checkAt = Infinity;
  let quietSince = null;

  // A new pick attack adds high frequencies even when the previous chord
  // is still ringing. Track both brightness and overall level.
  function envelope(samples, end) {
    let power = 0, detail = 0;
    for (let i = end - width; i < end; i++) {
      power += samples[i] ** 2;
      detail += (samples[i] - 2 * samples[i - 1] + samples[i - 2]) ** 2;
    }
    return { rms: Math.sqrt(power / width), bright: Math.sqrt(detail / width) };
  }

  /**
   * @param {Float32Array} samples Recent mono history (typically 200 ms), newest last.
   * @param {number} now Seconds on the input clock.
   * @returns {{chord:string|null, stroke:'down'|'up'|null, delay:number, evidence:import('./guitar-calibration.js').StrokeEvidence|null, tones:number[]|null}|null} A fresh pitched attack
   * with a chord name or null for an unrecognized shape. Silence returns no event.
   */
  return function read(samples, now) {
    // A poll can uncover two readings. Track both attacks but defer the
    // second decision to the next poll so it cannot overwrite the first.
    let result = null;
    function accept(frame, time) {
      result = observe(frame, time, now, !!result) ?? result;
    }
    const gap = last === null ? 0 : Math.round((now - last) * sampleRate);
    if (tail && now - onset > maxStrumDelay) {
      checkAt = Infinity;
      tail = null;
    }
    if (tail && gap <= samples.length && now - last >= 2 * poll) {
      // The first FFT and a quieter second pick can both fall in the gap.
      // Replay from the last poll, including enough pre-gap samples for
      // the three spectrum windows. Never bridge missing microphone data.
      let history = samples;
      if (gap + tail.length > samples.length) {
        history = new Float32Array(tail.length + gap);
        history.set(tail);
        history.set(samples.subarray(-gap), tail.length);
      }
      for (let time = last + poll; time < now - poll / 2; time += poll) {
        const end = history.length - Math.round((now - time) * sampleRate);
        accept(history.subarray(0, end), time);
      }
    } else missedMicFrames(samples, sampleRate, last, now, accept);
    accept(samples, now);
    // Retain just one spectrum snapshot's worth of input while undecided.
    if (checkAt === Infinity) tail = null;
    else {
      tail ??= new Float32Array(Math.min(samples.length, windowSize + 2 * maxHop));
      tail.set(samples.subarray(-tail.length));
    }
    return result;
  };

  function observe(samples, now, delivered, reported) {
    if (samples.length < windowSize) return null;
    // After a tuner or dialog closes, seed the envelope with the preceding
    // 80 ms so an already ringing chord isn't counted as a new strum.
    if (last === null) {
      for (let n = 1; n <= 4; n++) {
        const { rms, bright } = envelope(samples, samples.length - n * width);
        peak = Math.max(peak, rms);
        brightPeak = Math.max(brightPeak, bright);
      }
      last = now;
    }
    const { rms, bright } = envelope(samples, samples.length);
    const elapsed = Math.min(0.05, now - last);
    last = now;
    peak *= Math.exp(-elapsed / 0.2);
    brightPeak *= Math.exp(-elapsed / 0.12);
    // Muting all strings to change shapes can itself make a sharp attack.
    // If it immediately dies out, rearm before the next pick reaches the
    // strings instead of locking out the first stroke on the new chord.
    if (rms < Math.max(0.001, peak * 0.10)) {
      quietSince ??= now;
      if (now - quietSince >= 0.05 && now - onset < 0.16) {
        onset = -Infinity;
        checkAt = Infinity;
      }
    } else quietSince = null;
    // A quiet pick can spread its rise over two polls. While waiting for
    // a second look, don't let the first half mask the rest of that rise.
    const baseline = pendingTop && checkAt !== Infinity ? Math.min(earlierBright, brightPeak) : brightPeak;
    earlierBright = brightPeak;
    const attack = now - onset > 0.32 && rms >= 0.002 &&
      (rms > 1.65 * peak || (bright > 1.8 * baseline && rms > 0.65 * peak));

    // A new pick or a sharp mute can land on the lone string's recheck.
    // Finish the old reading before replacing its onset, baseline and sweep.
    let result = null;
    if (checkAt !== Infinity) {
      stroke.capture(samples, now - onset);
      if (!reported && (now >= checkAt || attack)) result = finish(samples, now, delivered, attack);
    }
    if (attack) {
      onset = now - elapsed / 2;
      pendingTop = 0;
      stroke.start();
      stroke.capture(samples, now - onset);
      checkAt = onset + 0.275;
      // Keep a full pre-attack gap even if the three later windows need
      // narrower spacing. Otherwise the new bass can leak into the baseline.
      prior.set(spectrum(samples.subarray(0, Math.max(windowSize, samples.length - maxHop))));
    }
    peak = Math.max(peak, rms);
    brightPeak = Math.max(brightPeak, bright);
    return result;
  }

  function finish(samples, now, delivered, attack) {
    const delay = now - onset;
    const due = checkAt;
    checkAt = Infinity;
    // A long stall can outlast the regular catch-up polls. Use only the
    // audio that was present at the deadline, if a whole FFT still fits.
    if (delay > 0.45 || attack) {
      const end = samples.length - Math.max(0, Math.round((now - due) * sampleRate));
      if (end < windowSize) return null;
      // The new pick may already dominate the spectrum. The first look's
      // levels still belong to the old attack, including its feedback.
      if (attack && pendingTop) return reading(null, pendingTop, delivered);
      samples = samples.subarray(0, end);
    }
    // Average three windows in one snapshot. At high device rates the
    // analyser's 32768-sample ceiling can require closer spacing.
    const hop = Math.min(maxHop, Math.floor((samples.length - windowSize) / 2));
    levels.fill(0);
    for (let frame = 0; frame < 3; frame++) {
      const peaks = spectrum(samples.subarray(0, samples.length - frame * hop));
      for (let m = 0; m < levels.length; m++) {
        levels[m] += Math.max(0, peaks[m] - 0.2 * prior[m]) * (3 - frame) / 6;
      }
    }
    // Discard clicks and unpitched noise rather than counting them as misses.
    const top = Math.max(...levels.subarray(36, 72));
    if (top < 0.001 || top < 0.12 * Math.max(...levels)) return null;
    const match = identify(levels, top, prior, previous);
    // A slow upstroke can reach its bass string after the first window.
    // Recheck an unresolved sweep once, keeping its original attack time.
    if (!match && delay < 0.35 && !attack) {
      pendingTop = top;
      checkAt = onset + 0.4;
      return null;
    }
    return reading(match, top, delivered);
  }

  function reading(match, top, delivered) {
    previous = match;
    const tones = feedback ? chordSignature(levels, top) : null;
    let notes = match?.notes;
    if (!notes && tones) {
      // For unknown chords, estimate sweep features on the strongest set
      // of pitches. Never show that tentative shape as a recognized chord.
      const strength = shape => shape.tones.reduce((sum, m) => sum + levels[m], 0);
      notes = shapes.reduce((a, b) => strength(a) >= strength(b) ? a : b).notes;
    }
    const evidence = stroke.measure(notes);
    return { chord: match?.chord ?? null, stroke: match ? classifyStroke(evidence, profile) : null, delay: delivered - onset, evidence, tones };
  }
}
