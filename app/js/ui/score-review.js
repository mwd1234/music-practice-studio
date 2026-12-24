// Inspect one bar at a time before accepting a scan. Only the caller's draft is
// changed. A written tie may have several heads but has one sounding note id.
import { $, html, svg } from './dom.js';
import { compileSong, measureAt, TPQ } from '../music/song.js';
import { FIRST_KEY, LAST_KEY, formatPitch, pitchLabel, spellMidi } from '../music/pitch.js';
import { layoutScore } from '../notation/layout.js';
import { renderMeasure, renderSignature } from '../notation/render.js';
import { createTransport } from '../engine/transport.js';
import { createNoteEditor } from './note-editor.js';

/**
 * @param {object} controls
 * @param {Pick<Parameters<typeof createTransport>[0], 'clock'|'latency'|'output'>} controls.audio
 * @param {() => boolean} controls.prepare
 * @param {() => boolean} controls.muted
 * @param {(index: number, measure: import('../music/song.js').SongMeasure) => void} [controls.onBar]
 */
export function createScoreReview({ audio, prepare, muted, onBar }) {
  const staff = $('reviewStaff'), select = $('reviewNote'), listen = $('reviewListen');
  /** @type {import('../music/song.js').Score|null} */
  let score = null;
  /** @type {import('../music/song.js').ScoreNote[]} */
  let notes = [];
  /** @type {Map<import('../music/song.js').SongNote, {midi: number, pitch: string}>} */
  const originals = new Map();
  /** @type {{song: import('../music/song.js').Song, bar: number, note: number}[]} */
  const undo = [];
  const editor = createNoteEditor({
    container: $('noteEditor'),
    change(next, noteId) {
      stop();
      remember(score.song);
      originals.clear();
      score = next;
      layout = null;
      show(index, noteId);
      if (noteId != null) preview();
    },
  });
  /** @type {ReturnType<typeof layoutScore>} */
  let layout;
  let index = 0, frame = 0;
  /** @type {'piece'|'bar'|'note'} */
  let mode = 'note';
  const player = createTransport({ ...audio, onChange() {
    labelListen();
    const playing = player.playing && mode === 'piece';
    $('reviewPlay').textContent = playing ? 'Stop' : 'Play piece';
    $('reviewPlay').setAttribute('aria-pressed', String(playing));
    if (player.ended) highlight();
  } });
  player.setSustain(false);

  function labelListen() {
    listen.textContent = player.playing && mode === 'bar' ? 'Stop' : muted() ? 'Unmute & hear' : 'Hear bar';
  }

  function error(message = '') {
    $('reviewError').textContent = message;
    $('reviewError').hidden = !message;
  }

  const selected = () => notes.find(n => n.id === Number(select.value));
  function highlight() {
    cancelAnimationFrame(frame);
    const moving = mode !== 'note' && player.playing;
    const at = player.position();
    if (moving && mode === 'piece') {
      const bar = measureAt(score, at);
      if (index !== bar) renderBar(bar);
    }
    const lit = moving ? notes.filter(n => n.start <= at && n.end > at).map(n => n.id) : [selected()?.id];
    for (const node of staff.querySelectorAll('[data-note]')) node.classList.toggle('lit', lit.includes(Number(node.dataset.note)));
    if (moving) frame = requestAnimationFrame(highlight);
  }
  function stop() {
    player.pause();
    highlight();
  }

  /** @param {'piece'|'bar'|'note'} [what] */
  function preview(what = 'note') {
    stop();
    if (!score || (what !== 'piece' && !notes.length) || !prepare()) return;
    mode = what;
    if (mode === 'piece') {
      player.load(score);
      player.seek(score.notes[0].start);
    } else if (mode === 'bar') {
      const measure = score.measures[index];
      player.load({ notes, duration: measure.end });
      player.seek(Math.max(measure.start, notes[0].start));
    } else {
      const note = { ...selected(), start: 0, end: 0.65, velocity: 0.75 };
      player.load({ notes: [note], duration: note.end });
    }
    player.play();
    highlight();
  }

  function selection() {
    const note = selected();
    $('pitchDown').disabled = !note || note.midi <= FIRST_KEY;
    $('pitchUp').disabled = !note || note.midi >= LAST_KEY;
    editor.update(score, index, note?.id);
    error();
  }

  function show(bar, keep = -1) {
    if (!score?.measures[bar]) return;
    stop();
    renderBar(bar, keep);
    highlight();
  }

  function renderBar(bar, keep = -1) {
    index = bar;
    const measure = score.measures[index];
    $('reviewMeasure').textContent = measure.number === String(index + 1)
      ? `Bar ${measure.number} of ${score.measures.length}` : `Bar ${measure.number}`;
    $('reviewJump').value = String(index);
    $('reviewPrev').disabled = index === 0;
    $('reviewNext').disabled = index === score.measures.length - 1;
    // In isolation each bar needs its own time, clefs and key, exactly once.
    layout ??= layoutScore({ ...score, measures: score.measures.map(m =>
      ({ ...m, newTime: true, newClefs: [], previousKey: null })) }, 66);
    const signature = renderSignature(layout, measure);
    const music = renderMeasure(score, layout, index);
    const { width } = layout.measures[index];
    signature.node.setAttribute('width', String(signature.width));
    music.setAttribute('x', String(signature.width));
    music.setAttribute('width', String(width));
    staff.replaceChildren(svg('svg', { viewBox: `0 0 ${signature.width + width} ${layout.height}` }, signature.node, music));

    notes = score.notes.filter(n => n.tick < measure.tick + measure.ticks && n.endTick > measure.tick);
    listen.disabled = select.disabled = !notes.length;
    labelListen();
    select.replaceChildren(...notes.map(n => {
      const beat = 1 + (n.tick - measure.tick) / (TPQ * 4 / measure.time[1]);
      const where = beat < 1 ? 'Tied' : `Beat ${Number(beat.toFixed(2))}`;
      return html('option', { value: String(n.id), selected: n.id === keep },
        `${n.hand === 'left' ? 'L' : 'R'} · ${where} · ${pitchLabel(n.pitch)}`);
    }));
    if (!notes.length) select.append(html('option', {}, 'No notes in this bar'));
    selection();
    onBar?.(index, score.song.measures[index]);
  }

  function remember(song) {
    undo.push({ song, bar: index, note: selected()?.id });
    if (undo.length > 20) undo.shift();
    $('undoNote').disabled = false;
  }

  function resetHistory() {
    undo.length = 0;
    $('undoNote').disabled = true;
    originals.clear();
  }

  // Restoring one bar must not detach a note edited across a bar line.
  /** @param {import('../music/song.js').Score} draft @param {number} bar */
  function crossingTies(draft, bar) {
    const { tick, ticks } = draft.measures[bar];
    return draft.notes.filter(n => n.tick < tick && n.endTick > tick ||
      n.tick < tick + ticks && n.endTick > tick + ticks)
      .map(n => [n.staff, n.midi, n.tick, n.endTick]);
  }

  /** @param {number} bar @param {import('../music/song.js').SongMeasure} original */
  function restore(bar, original) {
    if (!score?.measures[bar] || !original) return false;
    stop();
    const copy = structuredClone(score.song);
    copy.measures[bar] = structuredClone(original);
    let next;
    try {
      next = compileSong(copy);
      if (!next.notes.length) throw new Error('Keep at least one note in the piece.');
      if (JSON.stringify(crossingTies(score, bar)) !== JSON.stringify(crossingTies(next, bar))) {
        throw new Error('Restoring this bar would break a tie to another bar.');
      }
    } catch (err) {
      error(err instanceof Error ? err.message : 'Could not restore this bar.');
      return false;
    }
    if (index !== bar) renderBar(bar);
    remember(score.song);
    originals.clear();
    layout = null;
    score = next;
    show(bar);
    return true;
  }

  $('undoNote').onclick = () => {
    const previous = undo.pop();
    if (!previous) return;
    score = compileSong(previous.song);
    originals.clear();
    layout = null;
    $('undoNote').disabled = !undo.length;
    show(previous.bar, previous.note);
  };

  function transpose(delta) {
    const note = selected();
    if (!note) return;
    stop();
    const midi = note.midi + delta;
    const beforeEdit = structuredClone(score.song);
    const pitch = formatPitch(spellMidi(midi, score.measures[note.measure].key));
    const changed = new Map();
    for (const m of score.measures) for (const event of m.events) {
      event.heads.forEach((head, i) => {
        if (head.noteId !== note.id) return;
        const written = event.source.notes[i];
        changed.set(written, written.pitch);
        // Stepping back should also recover the original flat or sharp spelling.
        if (!originals.has(written)) originals.set(written, { midi: note.midi, pitch: written.pitch });
        const original = originals.get(written);
        written.pitch = midi === original.midi ? original.pitch : pitch;
      });
    }
    try {
      const next = compileSong(score.song);
      // A pitch collision in another voice can reassign a continuation.
      if (next.measures.some((m, i) => m.events.some((event, j) =>
        event.heads.some((head, k) => head.noteId !== score.measures[i].events[j].heads[k].noteId)))) {
        throw new Error('That change would break a tie. Try adjusting the other note first.');
      }
      remember(beforeEdit);
      score = next;
      layout = null;
    } catch (err) {
      for (const [written, before] of changed) written.pitch = before;
      error(err instanceof Error ? err.message : 'Could not adjust that pitch.');
      return;
    }
    show(index, note.id);
    preview();
  }

  $('reviewPrev').onclick = () => show(index - 1);
  $('reviewNext').onclick = () => show(index + 1);
  $('reviewJump').onfocus = stop;
  $('reviewJump').onchange = () => show(Number($('reviewJump').value));
  $('noteEditor').addEventListener('click', event => {
    if (event.target.closest('#addNote, #removeNote')) stop();
  }, true);
  $('reviewPlay').onclick = () => player.playing && mode === 'piece' ? stop() : preview('piece');
  listen.onclick = () => player.playing && mode === 'bar' ? stop() : preview('bar');
  select.onchange = () => { selection(); preview(); };
  staff.onclick = event => {
    const head = event.target.closest('[data-note]');
    if (head) { select.value = head.dataset.note; selection(); preview(); }
  };
  $('pitchDown').onclick = () => transpose(-1);
  $('pitchUp').onclick = () => transpose(1);

  return {
    /** @param {import('../music/song.js').Song} song @param {number} [bar] */
    load(song, bar) {
      score = compileSong(song);
      resetHistory();
      layout = null;
      $('reviewJump').replaceChildren(...score.measures.map(m => new Option('Measure ' + m.number, String(m.index))));
      show(score.measures[bar] ? bar : score.notes[0].measure);
    },
    play: () => preview('piece'),
    stop,
    show,
    restore,
    get index() { return index; },
    clear() {
      stop();
      player.load({ notes: [], duration: 0 });
      score = null;
      layout = null;
      resetHistory();
      editor.clear();
      $('reviewJump').replaceChildren();
      notes = [];
      staff.replaceChildren();
      select.replaceChildren();
      $('reviewMeasure').textContent = '';
      error();
    },
    get song() { return score?.song; },
    get canPractice() { return notes.some(note => note.measure === index); },
    get editedBar() { return undo.at(-1)?.bar; },
  };
}
