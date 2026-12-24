import { $, html, svg, clamp } from './dom.js';
import { guitarPitch, stringName, STRING_COUNT, LAST_FRET } from '../music/guitar.js';
import { pitchLabel, pitchClassLabel, spellMidi } from '../music/pitch.js';

export const icon = name => svg('svg', { 'aria-hidden': 'true' }, svg('use', { href: '#i-' + name }));
export const pitchName = midi => pitchLabel(spellMidi(midi));
export const noteName = step => pitchClassLabel(spellMidi(guitarPitch(step.string, step.fret)));
const fingers = ['', 'Index', 'Middle', 'Ring', 'Little'];
const strings = Array.from({ length: STRING_COUNT }, (_, i) => i + 1);
const frets = Array.from({ length: LAST_FRET + 1 }, (_, i) => i);
const position = ({ string, fret }) => 'String ' + string + ' · ' + (fret ? 'Fret ' + fret : 'Open');
const moves = {
  hammer: { mark: 'h', title: 'Hammer-on', action: 'Hammer on to' },
  pull: { mark: 'p', title: 'Pull-off', action: 'Pull off to' },
  slideUp: { mark: '/', title: 'Slide up', action: 'Slide up to' },
  slideDown: { mark: '\\', title: 'Slide down', action: 'Slide down to' },
};

export function createBoard(onPick) {
  const board = $('board');
  const labels = html('div', { className: 'frets', ariaHidden: 'true' }, html('span'),
    ...frets.map(fret => html('span', {}, fret ? String(fret) : 'Open')));
  const neck = html('div', { className: 'neck' });
  const cells = strings.map(string => {
    const row = html('div', { className: 'string' }, html('span', { ariaHidden: 'true' }, String(string)));
    const buttons = frets.map(fret => {
      const name = pitchName(guitarPitch(string, fret));
      const marker = html('span', {}, fret ? '' : stringName(string));
      const button = html('button', {
        tabIndex: -1, ariaLabel: position({ string, fret }) + ' · ' + name,
        onclick: () => onPick({ string, fret }),
        onfocus: () => {
          for (const cell of neck.querySelectorAll('button')) cell.tabIndex = cell === button ? 0 : -1;
        },
        onkeydown: e => {
          if (e.repeat && e.key === 'Enter') e.preventDefault();
          const delta = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
          if (!delta) return;
          e.preventDefault();
          cells[clamp(string - 1 + delta[0], 0, strings.length - 1)][clamp(fret + delta[1], 0, LAST_FRET)].button.focus();
        },
      }, marker);
      Object.assign(button.dataset, { string, fret });
      row.append(button);
      return { button, marker, string, fret };
    });
    neck.append(row);
    return buttons;
  });
  board.append(labels, neck);

  /** @param {import('../music/guitar.js').GuitarLesson} lesson */
  function load(lesson, strums = 0) {
    const tab = $('tab');
    tab.classList.toggle('stacked', !!strums);
    const label = strums ? 'Strum ' + lesson.chord + ' together. ' : 'Tab, left to right. ';
    const techniques = [...new Set(lesson.steps.map(step => step.move).filter(Boolean))];
    const key = $('leadKey');
    key.hidden = !techniques.length;
    key.replaceChildren(...techniques.map(move =>
      html('span', {}, html('b', {}, moves[move].mark), moves[move].title)));
    if (techniques.length) key.append(html('small', {}, 'The mic checks pitches. Listen for a smooth connection between them.'));
    tab.setAttribute('aria-label', label + lesson.steps.map(step =>
      (step.move ? moves[step.move].title + ' · ' : '') + position(step)).join(', '));
    const staff = html('div', { className: 'tabLines', ariaHidden: 'true' },
      ...strings.map(s => html('div', {}, s === 1 ? 'e' : stringName(s))));
    const columns = strums ? Array.from({ length: strums }, () => lesson.steps) : lesson.steps.map(step => [step]);
    const notes = columns.map(group => html('div', { className: 'column' }, ...group.map(({ string, fret, move }) => {
      const digit = html('b', {}, String(fret));
      digit.style.setProperty('--row', String(string - 1));
      if (move) digit.dataset.move = moves[move].mark;
      return digit;
    })));
    tab.replaceChildren(staff, ...notes);
    if (strums === 1) tab.append(html('p', {}, 'Play the stacked frets together. A zero means an open string.'));
    $('ticks').replaceChildren(...notes.map(() => html('i')));
    // Chord lessons show all held fingers. A cross marks a skipped string.
    for (const { button, marker, string, fret } of cells.flat()) {
      const shape = lesson.chord && lesson.steps.find(s => s.string === string);
      const skip = lesson.chord && !shape;
      button.classList.toggle('hold', !!fret && shape?.fret === fret);
      button.classList.toggle('skip', !fret && !!skip);
      marker.textContent = fret ? (shape?.fret === fret ? String(shape.finger) : '') : skip ? '×' : stringName(string);
    }
    return function update({ index, results, streak }) {
      const step = columns[index]?.[0];
      const from = step?.move ? lesson.steps[index - 1] : null;
      $('practice').dataset.index = String(index);
      const count = columns.length;
      $('step').textContent = (strums ? 'Strum ' : 'Note ') + Math.min(index + 1, count) + ' of ' + count;
      $('streak').querySelector('b').textContent = streak + ' streak';
      notes.forEach((column, i) => {
        const state = results[i] || (i === index ? 'current' : '');
        column.dataset.state = $('ticks').children[i].dataset.state = state;
      });
      for (const { button, marker, string, fret } of cells.flat()) {
        const active = step?.string === string && step?.fret === fret;
        const origin = from?.string === string && from?.fret === fret;
        button.classList.toggle('origin', origin);
        button.classList.toggle('target', !!columns[index]?.some(s => s.string === string && s.fret === fret));
        if (fret && !lesson.chord) marker.textContent = active ? String(step.finger) : origin ? String(from.finger) : '';
        if (!neck.contains(document.activeElement)) button.tabIndex = active ? 0 : -1;
      }
      if (!step) return;
      if (strums) {
        $('note').textContent = lesson.chord;
        $('target').textContent = 'Strum ' + lesson.chord;
        $('position').textContent = 'Strings ' + step.string + ' to ' + lesson.steps.at(-1).string;
        return;
      }
      const name = noteName(step);
      const octave = step.fret === 0 && step.string === 6 ? 'low ' : step.fret === 0 && step.string === 1 ? 'high ' : '';
      $('note').textContent = name;
      const action = step.move ? moves[step.move].action : techniques.length ? 'Pick' : 'Play';
      $('target').textContent = action + ' ' + octave + name;
      const finger = step.finger ? ' · ' + fingers[step.finger] + ' (' + step.finger + ')' : '';
      $('position').textContent = position(step) + finger + (step.stroke ? ' · ' + step.stroke : '');
    };
  }
  return { load };
}
