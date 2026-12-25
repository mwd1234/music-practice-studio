import { attachOnly } from '../studio-mode.js';
import { $, html } from './dom.js';
import * as library from '../library.js';
import { chartChords, chartFromNotes, chartProblem, chartSymbols, playableSection, readChart } from '../music/guitar-songs.js';

/** @param {{onSelect: (song: {title: string, bars: string[]}) => void}} options */
export function createSongPicker({ onSelect }) {
  const dialog = $('songPicker');
  const pieces = html('select', { id: 'songLibrary' });
  const load = html('button', { id: 'songLoad' }, 'Load');
  const file = html('input', {
    type: 'file', hidden: true, id: 'songFile',
    accept: '.musicxml,.xml,.mxl,.mid,.midi,.txt,.crd,.cho,.chopro,.chordpro,.pro',
  });
  const browse = html('button', { id: 'songBrowse', onclick: () => file.click() }, 'Open file');
  const title = html('input', { id: 'songTitle', placeholder: 'My chart', maxLength: 100, autocomplete: 'off' });
  const chart = html('textarea', { id: 'songChords', rows: 3, spellcheck: false, placeholder: 'Separate chords with spaces' });
  const count = html('b', { id: 'songCount' });
  const status = html('p', { id: 'songStatus', role: 'status' });
  const libraryStatus = html('p', { id: 'songLibraryStatus', role: 'status' });
  const note = html('p', { id: 'songNote' });
  const section = html('button', { id: 'songSection', hidden: true });
  const use = html('button', { className: 'primary', id: 'songUse' }, 'Practice this song');
  const shortcuts = chartChords.map(chord => html('button', {
    ariaLabel: 'Add ' + chord,
    onclick() {
      const gap = [...chart.value.matchAll(/[^|,\s]+/g)].find(m => !chartChords.includes(m[0]));
      if (chart.selectionStart !== chart.selectionEnd) chart.setRangeText(chord, chart.selectionStart, chart.selectionEnd, 'end');
      else if (gap) chart.setRangeText(chord, gap.index, gap.index + gap[0].length, 'end');
      else {
        chart.value = (chart.value.trim() + ' ' + chord).trim();
        chart.scrollTop = chart.scrollHeight;
      }
      edited();
    },
  }, chord));
  dialog.setAttribute('aria-labelledby', 'songHeading');
  chart.setAttribute('aria-describedby', 'songNote songStatus');
  dialog.replaceChildren(
    html('button', { className: 'close', ariaLabel: 'Close songs', onclick: () => dialog.close() }, '×'),
    html('div', {},
      html('small', {}, 'Strum Run'),
      html('h2', { id: 'songHeading' }, 'My songs'),
      html('p', {}, 'Choose a saved piece, open a file or type your chords. Play one 4/4 bar per symbol in written order.'),
      html('section', { id: 'songSources' },
        html('label', { htmlFor: pieces.id }, 'Saved pieces'),
        html('div', {}, pieces, load), libraryStatus,
        html('div', {}, browse, file, html('span', {}, 'ChordPro, text, MusicXML or MIDI')),
        html('p', { className: 'songPrivacy' }, 'This practice chart won’t change your saved piece.'))),
    html('div', {},
      html('label', { htmlFor: title.id }, 'Title'), title,
      html('div', { className: 'chartTop' }, html('label', { htmlFor: chart.id }, 'Your chords'), count),
      chart,
      html('div', { className: 'songKeys' }, ...shortcuts),
      note, status, section, use),
  );

  let session = 0;
  let reading = false;
  let entries = [];
  function edited() {
    section.hidden = true;
    note.textContent = 'Check the chord order before you play.';
    validate();
  }

  function offerSection(bars, explanation) {
    const { start, length } = playableSection(bars);
    section.hidden = !length || length === bars.length;
    if (section.hidden) return;
    const label = length === 1 ? 'bar ' + (start + 1) : 'bars ' + (start + 1) + '–' + (start + length);
    let excerpt = false;
    const action = 'Practice just ' + label;
    section.textContent = action;
    section.onclick = () => {
      excerpt = !excerpt;
      chart.value = (excerpt ? bars.slice(start, start + length) : bars).join(' ');
      note.textContent = excerpt ? 'Using ' + label + ' from the chart.' : explanation;
      section.textContent = excerpt ? 'Restore full chart' : action;
      validate();
    };
  }

  function validate() {
    const bars = chartSymbols(chart.value);
    const error = chartProblem(bars);
    count.textContent = bars.length + (bars.length === 1 ? ' bar' : ' bars');
    status.textContent = bars.length && error ? error : '';
    chart.setAttribute('aria-invalid', String(Boolean(bars.length && error)));
    use.disabled = reading || !!error;
  }

  function busy(value) {
    reading = value;
    for (const el of [chart, title, browse, section, ...shortcuts]) el.disabled = value;
    pieces.disabled = value || !entries.length;
    load.disabled = value || !pieces.value;
    use.disabled = value || !!chartProblem(chartSymbols(chart.value));
  }

  async function preview(read) {
    const current = session;
    busy(true);
    status.textContent = 'Reading chords…';
    try {
      const result = await read();
      if (current !== session) return;
      if (!result.bars.length) throw new Error('No chords found. Type them or choose a different file.');
      title.value = result.title.slice(0, title.maxLength);
      chart.value = result.bars.join(' ');
      note.textContent = result.note;
      offerSection(result.bars, result.note);
      validate();
    } catch (error) {
      if (current !== session) return;
      status.textContent = error instanceof Error ? error.message : 'Could not read this chart.';
    } finally {
      if (current === session) busy(false);
    }
  }

  file.onchange = () => {
    const chosen = file.files[0];
    file.value = '';
    if (chosen) preview(() => readChart(chosen, new DOMParser()));
  };
  load.onclick = () => preview(async () => {
    const entry = entries.find(e => e.id === pieces.value);
    const { file, music } = await entry.open();
    const result = music?.song ? chartFromNotes(music.song) : await readChart(file, new DOMParser());
    return { ...result, title: entry.title };
  });
  pieces.onchange = () => { load.disabled = !pieces.value; };
  chart.oninput = edited;
  use.onclick = () => {
    const bars = chartSymbols(chart.value);
    if (reading || chartProblem(bars)) return;
    dialog.close();
    onSelect({ title: title.value.trim() || 'My chart', bars });
  };

  async function open() {
    if (dialog.open) return;
    const current = ++session;
    entries = [];
    pieces.replaceChildren(html('option', { value: '' }, 'Looking for pieces…'));
    libraryStatus.textContent = '';
    busy(false);
    validate();
    dialog.showModal();
    dialog.scrollTop = 0;
    try {
      const saved = await library.songEntries();
      if (current !== session) return;
      entries = saved.filter(e => !e.sheet || e.playable);
      pieces.replaceChildren(...entries.map(e => html('option', { value: e.id }, e.title)));
      if (!entries.length) pieces.append(html('option', { value: '' }, 'No playable pieces yet'));
      if (entries.length < saved.length) libraryStatus.textContent = attachOnly
        ? 'Attach MusicXML or MIDI to reading-only sheets in Piano to use them here.'
        : 'Scan reading-only sheets in Piano Practice to use them here.';
      busy(reading);
    } catch (error) {
      if (current !== session) return;
      pieces.replaceChildren(html('option', { value: '' }, 'Library unavailable'));
      libraryStatus.textContent = error instanceof Error ? error.message : 'Could not open the library.';
    }
  }
  dialog.addEventListener('close', () => { session++; });
  $('songs').onclick = open;
  return { open };
}
