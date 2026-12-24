// A visual readout of a rhythm round. All timing and scoring stay in the
// transport and rhythm engine, even if a frame is dropped or the page rotates.
import { $, clamp, reducedMotion } from './dom.js';
import { lanes } from './keyboard.js';
import { nextPulse } from '../engine/beats.js';
import { pitchLabel } from '../music/pitch.js';

/** @param {ReturnType<typeof import('../engine/rhythm.js').createRhythm>} round
 * @param {import('../music/song.js').Score} score
 * @param {number} origin @param {number} rate */
export function createRunView(round, score, origin, rate) {
  const canvas = /** @type {HTMLCanvasElement} */ ($('roll'));
  const ctx = canvas.getContext('2d');
  const horizon = clamp(4 * 60 / (score.bpm * rate), 1.6, 3.8);
  // Simultaneous strikes get a mark in each lane. The newest strike
  // replaces the previous mark when the same key repeats.
  const flashes = new Map();

  function report(kind = '', midi = null) {
    const { points, streak } = round.run;
    $('runPoints').textContent = points.toLocaleString() + ' pts';
    $('runStreak').textContent = streak + ' streak';
    if (!kind) return;
    const at = performance.now();
    if (kind === 'missed' || kind === 'uncertain') {
      const step = (kind === 'missed' ? round.misses : round.unclear).at(-1);
      for (const note of step.missing) flashes.set(note.midi, { at, kind });
      for (const note of step.doubtful ?? []) flashes.set(note.midi, { at, kind: 'uncertain' });
    } else flashes.set(midi, { at, kind });
  }
  report();

  function draw(seconds, hints) {
    const rect = canvas.getBoundingClientRect();
    const { width, height } = rect;
    if (height < 1 || width < 1) return;
    const dpr = Math.min(devicePixelRatio, 2);
    const w = Math.round(width * dpr), h = Math.round(height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const keys = $('keys').getBoundingClientRect();
    const offset = keys.left - rect.left;
    const unit = keys.width / 52;
    const line = height - 10;
    const scale = line / horizon;
    const xFor = midi => offset + lanes.get(midi).center * unit;
    const yFor = time => line - (time - seconds) * scale;
    for (const [midi, lane] of lanes) {
      const x = xFor(midi);
      if (lane.black || x < -unit || x > width + unit) continue;
      if (midi % 12 === 0) {
        ctx.fillStyle = '#93c1ff10';
        ctx.fillRect(x - unit / 2, 0, unit, height);
      }
      ctx.fillStyle = '#bbd5ff20';
      ctx.fillRect(x - unit / 2, 0, 1, height);
    }
    // Use actual pulses so compound meter, pickups and tempo markings line up.
    let beat = nextPulse(score, origin + Math.max(0, seconds) * rate);
    while (beat && beat.start < origin + (seconds + horizon) * rate) {
      const y = yFor((beat.start - origin) / rate);
      ctx.fillStyle = beat.number === 1 ? '#bbd5ff50' : '#bbd5ff1f';
      ctx.fillRect(0, y, width, 1);
      beat = nextPulse(score, beat.end);
    }
    // Draw only the next few seconds, independent of score length.
    for (let i = round.completed; i < round.targets.length; i++) {
      const target = round.targets[i], y = yFor(target.time);
      if (y < -2) break;
      const notes = i === round.completed ? round.remaining : target.notes;
      for (const note of notes) {
        const x = xFor(note.midi);
        const left = note.hand === 'left';
        const hand = left ? 'L' : 'R';
        const color = left ? '#ffd081' : '#88c1ff';
        const bottom = Math.min(line, y);
        const short = notes.some(n => Math.abs(n.midi - note.midi) === 1);
        const size = clamp(unit * (short ? 0.42 : lanes.get(note.midi).black ? 0.61 : 0.8), 12, 44);
        const duration = (note.end - note.start) / rate;
        const length = clamp(duration * scale - 5, 16, Math.max(18, line * 0.57));
        if (x < 0 || x > width) {
          ctx.fillStyle = color;
          ctx.font = 'bold 12px sans-serif';
          ctx.fillText((x < 0 ? '‹ ' : '') + hand + (x > width ? ' ›' : ''), x < 0 ? 12 : width - 12, bottom - 10);
          continue;
        }
        if (i === round.completed) {
          const glow = ctx.createLinearGradient(0, bottom, 0, line + 1);
          glow.addColorStop(0, color + '16');
          glow.addColorStop(1, color + '52');
          ctx.fillStyle = glow;
          ctx.fillRect(x - size / 2, bottom, size, line - bottom);
        }
        const fill = ctx.createLinearGradient(0, bottom - length, 0, bottom);
        fill.addColorStop(0, left ? '#ed9c48' : '#437cf6');
        fill.addColorStop(1, color);
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.roundRect(x - size / 2, bottom - length, size, length, Math.min(size / 3, 8));
        ctx.fill();
        ctx.strokeStyle = '#ffffff91';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#102442';
        ctx.font = 'bold 12px sans-serif';
        ctx.fillText(hand, x, bottom - (length >= 34 && hints && size > 18 ? 24 : 9), size - 3);
        if (length >= 34 && hints && size > 18) ctx.fillText(pitchLabel(note.pitch), x, bottom - 10, size - 3);
      }
    }
    const band = ctx.createLinearGradient(0, line - 16, 0, line);
    band.addColorStop(0, '#61eacc00');
    band.addColorStop(1, '#61eacc50');
    ctx.fillStyle = band;
    ctx.fillRect(0, line - 16, width, 16);
    ctx.fillStyle = '#84ffde';
    ctx.fillRect(0, line, width, 3);
    const now = performance.now();
    for (const [midi, { at, kind }] of flashes) {
      const life = (now - at) / 490;
      if (life >= 1 || !lanes.has(midi)) { flashes.delete(midi); continue; }
      const x = xFor(midi);
      const y = line - 16 - (reducedMotion.matches ? 0 : life * 34);
      const missed = kind === 'missed' || kind === 'wrong';
      const hit = kind === 'onTime' || kind === 'partial';
      ctx.globalAlpha = 1 - life;
      ctx.fillStyle = missed ? '#ffb8b2' : hit ? '#96ffe3' : kind === 'uncertain' ? '#c2dbff' : '#ffe1a9';
      ctx.beginPath();
      ctx.arc(x, y, clamp(unit * 0.28, 8, 14), 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = '#122949';
      ctx.font = 'bold 13px sans-serif';
      ctx.fillText(missed ? '×' : hit ? '✓' : kind === 'uncertain' ? '?' : '~', x, y + 1);
    }
    ctx.globalAlpha = 1;
  }
  return { report, draw };
}
