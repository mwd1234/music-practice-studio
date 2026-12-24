// The result can explain a partial chord using just score notes. No input
// samples or event log are needed, and these details expire with the result.
import { $, html } from './dom.js';
import { pitchLabel, pitchWords } from '../music/pitch.js';

/** @typedef {import('../music/song.js').ScoreNote} Note
 * @typedef {import('../engine/rhythm.js').MissedStep} MissedStep
 */

// Two staves can name a single physical key, even with different spellings.
/** @param {Note[]} notes */
function keys(notes) {
  /** @type {Map<number,Note[]>} */
  const byKey = new Map();
  for (const note of notes) {
    if (!byKey.has(note.midi)) byKey.set(note.midi, []);
    byKey.get(note.midi).push(note);
  }
  return [...byKey.values()].sort((a, b) => a[0].midi - b[0].midi);
}

/** @param {Note[]} notes */
function badge(notes) {
  const hand = notes.every(n => n.hand === notes[0].hand) ? notes[0].hand : 'both';
  const letter = hand === 'both' ? 'L/R' : hand === 'left' ? 'L' : 'R';
  const pitches = format => [...new Set(notes.map(n => format(n.pitch)))].join('/');
  const node = html('span', { className: 'reviewPitch ' + hand }, letter + ' ' + pitches(pitchLabel));
  node.dataset.midi = String(notes[0].midi);
  node.setAttribute('aria-label', (hand === 'both' ? 'Shared key' : hand + ' hand') + ' ' + pitches(pitchWords));
  return node;
}

/** @param {Note[]} notes */
function preview(notes) {
  const pitches = keys(notes);
  return [badge(pitches[0]), pitches.length > 1 ? ' +' + (pitches.length - 1) : ''];
}

/** @param {MissedStep} step */
export function showMiss(step, mic) {
  const cue = $('cue');
  cue.dataset.grade = 'missed';
  cue.replaceChildren(mic ? 'Not heard ' : 'Missed ', ...preview(step.missing));
}

const beatLabel = beat => 'Beat ' + Number(beat.toFixed(3));

/** @param {MissedStep} step */
function row(step, mic, unsure, practice, label) {
  const notes = html('div', { className: 'reviewNotes' });
  if (!unsure) {
    notes.append(html('div', { className: 'missingKeys' }, mic ? 'Not heard' : 'Missed', ...keys(step.missing).map(badge)));
  }
  const doubtful = unsure ? step.missing : step.doubtful;
  if (doubtful?.length) {
    notes.append(html('div', { className: 'unclearKeys' }, 'Unclear', ...keys(doubtful).map(badge)));
  }
  if (step.matched.length) {
    notes.append(html('div', { className: 'matchedKeys' }, mic ? 'Heard' : 'Played', ...keys(step.matched).map(badge)));
  }
  const line = html('li', {}, html('strong', {}, beatLabel(step.beat)), notes);
  if (practice) {
    const change = html('button', { className: 'practiceChange', onclick: () => practice(step) }, 'Practice change');
    change.setAttribute('aria-label', 'Practice change at ' + label.toLowerCase() + ', ' + beatLabel(step.beat).toLowerCase());
    line.append(change);
  }
  return line;
}

function clearNotes() {
  // A retry may already have reopened the dialog by the time close fires.
  if ($('rhythmResult').open) return;
  $('missedDetails').onclick = $('missedMore').onclick = $('missedMeasure').onchange = null;
  for (const id of ['missedList', 'missedExample', 'missedSummary', 'missedMeasure', 'missedTotal']) $(id).replaceChildren();
}

/** @param {import('../music/song.js').Score} score @param {MissedStep[]} misses
 * @param {boolean} mic @param {(measure:number)=>void} practice
 * @param {(step:MissedStep)=>void} [transition] @param {MissedStep[]} [unclear] */
export function showMissedNotes(score, misses, mic, practice, transition, unclear = []) {
  const button = $('missedDetails'), dialog = $('missedDialog'), list = $('missedList');
  const select = $('missedMeasure');
  clearNotes();
  const steps = [...misses, ...unclear].sort((a, b) => a.measure - b.measure || a.beat - b.beat);
  button.hidden = !steps.length;
  if (!steps.length) return;
  const neutral = new Set(unclear);
  const count = notes => new Set(notes.map(n => n.midi)).size;
  const missed = misses.reduce((sum, s) => sum + count(s.missing), 0);
  const uncertain = steps.reduce((sum, s) => sum + count(neutral.has(s) ? s.missing : s.doubtful ?? []), 0);
  const total = [
    missed ? missed + (missed === 1 ? ' note' : ' notes') + (mic ? ' not heard' : ' missed') : '',
    uncertain ? uncertain + (uncertain === 1 ? ' unclear note' : ' unclear notes') : '',
  ].filter(Boolean).join(' · ');
  const first = steps[0];
  const label = measure => 'Measure ' + score.measures[measure].number;
  $('missedSummary').textContent = total;
  const status = neutral.has(first) ? ' · Unclear ' : ' ';
  $('missedExample').replaceChildren(label(first.measure) + ' · ' + beatLabel(first.beat) + status, ...preview(first.missing));
  $('missedTotal').textContent = total + ' across ' + steps.length + (steps.length === 1 ? ' step' : ' steps');
  $('micEstimate').hidden = !mic;

  // Mount longer passages in batches of complete measures. The picker can
  // also go straight to a late measure without rendering all the earlier ones.
  const measures = [...new Set(steps.map(s => s.measure))];
  select.hidden = measures.length < 3;
  if (!select.hidden) {
    select.append(new Option('All ' + measures.length + ' measures', ''));
    for (const measure of measures) select.append(new Option(label(measure), String(measure)));
  }
  let visible = steps;
  let index = 0;
  function drill(step) {
    dialog.close();
    $('rhythmResult').close();
    transition(step);
  }
  function more() {
    const end = index + 24;
    while (index < visible.length && index < end) {
      const measure = visible[index].measure;
      const action = html('button', { className: 'secondary' }, 'Practice');
      action.setAttribute('aria-label', 'Practice ' + label(measure).toLowerCase());
      action.onclick = () => {
        dialog.close();
        $('rhythmResult').close();
        practice(measure);
      };
      const lines = html('ul');
      while (visible[index]?.measure === measure) {
        const step = visible[index++];
        lines.append(row(step, mic, neutral.has(step), transition && drill, label(measure)));
      }
      const section = html('section', {}, html('div', { className: 'missedHeader' },
        html('h3', {}, label(measure)), action), lines);
      section.dataset.measure = String(measure);
      list.append(section);
    }
    $('missedMore').hidden = index === visible.length;
  }
  select.onchange = () => {
    visible = select.value ? steps.filter(s => s.measure === Number(select.value)) : steps;
    list.replaceChildren();
    index = 0;
    more();
    dialog.scrollTop = 0;
  };
  button.onclick = () => {
    if (!index) more();
    dialog.showModal();
    dialog.scrollTop = 0;
  };
  $('missedMore').onclick = more;
  $('rhythmResult').onclose = clearNotes;
}
