import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { chartFromText, chartFromXml, chartProblem, chartSymbols, playableSection, readChart } from '../app/js/music/guitar-songs.js';
import { progressions } from '../app/js/music/strum-drills.js';

test('the guitar chart reader keeps only ChordPro symbols and preserves repeated holds', async () => {
  const symbols = progressions[0].chords;
  const body = symbols.map(s => '[' + s + '] words').join(' ');
  const text = '{title: Shape check}\n# [ignore]\n{start_of_verse}\n' + body + '\n{end_of_verse}';
  const result = await readChart(new File([text], 'check.cho'), new DOMParser());
  assert.equal(result.title, 'Shape check');
  assert.deepEqual(result.bars, symbols);
  assert.deepEqual(chartFromText(' | G | G | ', 'Chart').bars, ['G', 'G']);
  assert.throws(() => chartFromText('[Em] [', 'Chart'), /brackets/);
  assert.equal(chartProblem(result.bars), '');
  assert.match(chartProblem(chartSymbols('   ')), /at least/);
  assert.match(chartProblem(chartSymbols('F#m')), /Bar 1.*F#m/);
  assert.match(chartProblem(chartSymbols('Em | ?')), /Bar 2/);
  assert.match(chartProblem(Array(257).fill('A')), /256/);
  assert.deepEqual(playableSection(['G', '?', 'C', 'C', '?', 'G']), { start: 2, length: 2 });
  assert.equal(playableSection(['?', '?']).length, 0);
});

const score = part => '<score-partwise><part-list/><part id="P1">' + part + '</part></score-partwise>';
const label = (quality = 'minor', addition = '') =>
  '<harmony><root><root-step>E</root-step></root><kind>' + quality + '</kind>' + addition + '</harmony>';
const parse = body => chartFromXml(score(body), 'Fixture', new DOMParser()).bars;

test('MusicXML holds written harmony through blank bars and flags unsupported chords for review', () => {
  assert.deepEqual(parse('<measure/><measure>' + label() + '</measure><measure/>'), ['?', 'Em', 'Em']);
  const invalid = [label('dominant'), label('major', '<degree/>'), label('major', '<bass/>')];
  assert.deepEqual(parse('<measure>' + invalid.join('') + '</measure>'), ['?', '?', '?']);
  assert.throws(() => chartFromXml('<score-timewise/>', 'bad', new DOMParser()), /partwise/);
});

test('unlabeled scores need a complete triad to suggest a shape', async () => {
  const sounding = step => '<note>' + (step === 'C' ? '' : '<chord/>') +
    '<pitch><step>' + step + '</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>';
  const notes = ['C', 'E', 'G'].map(sounding).join('');
  const bars = [notes, notes + sounding('B'), sounding('C')].map(group => '<measure>' + group + '</measure>').join('');
  const file = new File([score(bars)], 'A score.musicxml');
  const chart = await readChart(file, new DOMParser());
  assert.equal(chart.title, 'A score');
  assert.deepEqual(chart.bars, ['C', '?', '?']);
});
