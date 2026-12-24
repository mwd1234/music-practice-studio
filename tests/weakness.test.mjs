import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileSong } from '../app/js/music/song.js';
import { createPractice } from '../app/js/engine/practice.js';
import { createRhythm } from '../app/js/engine/rhythm.js';
import { createSkillCounter, weaknesses } from '../app/js/engine/weakness.js';
import { HistoryError, readAttempt, readHistory } from '../app/js/history.js';

const score = compileSong(JSON.parse(readFileSync(new URL('../app/songs/first-steps.json', import.meta.url), 'utf8')));
/** @typedef {import('../app/js/history.js').Attempt} Attempt */

let counter = 0;
/** @returns {Attempt} */
function firstBar(wrong = true) {
  const session = createPractice(score, { to: 0 });
  if (wrong) {
    session.press(62);
    session.press(62);
  }
  assert.equal(session.skills, undefined);
  for (const step of score.steps.filter(s => s.measure === 0)) session.press(step.notes[0].midi);
  assert.ok(session.done);
  return readAttempt({
    id: 'local:1-2-3-' + ++counter, at: counter, hand: 'both', from: 0, to: 0, mode: 'learn',
    total: session.total, correct: session.firstTry, bpm: 60, hints: true, seconds: 12,
    hardest: session.hardest, bars: session.bars, skills: session.skills,
  });
}

test('the coach counts steps once, requires repeated evidence, and retires a resolved weakness', () => {
  const first = firstBar();
  assert.deepEqual(first.skills, [{ kind: 'right', total: 3, errors: 1, focus: 0, from: 0 }]);
  const rounds = [first];
  const insights = now => weaknesses([{ id: 'first', rounds }], now);
  assert.deepEqual(insights(undefined), []);
  rounds.unshift(firstBar());
  assert.deepEqual(insights(first.at), [], 'future observations cannot affect a prior recommendation');
  const [tip] = insights(undefined);
  assert.equal(tip.kind, 'right');
  assert.equal(tip.hand, 'right', 'only right-hand attacks occur in this both-hands selection');
  assert.match(tip.evidence, /2 of 6 right-hand steps/);
  assert.equal(tip.rounds, 2);
  assert.equal(tip.mode, 'learn');
  assert.equal(tip.focus, 0);
  assert.equal(tip.bpm, 55);
  rounds.unshift(firstBar(false), firstBar(false));
  assert.deepEqual(insights(undefined), []);
});

test('an octave jump keeps the lead-in bar, and matching evidence can come from different pieces', () => {
  const measure = createSkillCounter();
  // Inspect the two distinct Cs of the final octave as separate observations.
  const [low, high] = score.steps.at(-1).notes;
  for (const [note, bar] of /** @type {const} */ ([[low, 0], [high, 0], [low, 1]])) {
    measure.observe([{ ...note, measure: bar, hand: 'left' }], bar === 1);
  }
  const skills = measure.summary();
  assert.deepEqual(skills.find(s => s.kind === 'leftLeap'), { kind: 'leftLeap', total: 2, errors: 1, focus: 1, from: 0 });
  const make = () => readAttempt({ ...firstBar(), hand: 'left', to: 1, hardest: 1, skills, bars: [
    { measure: 0, total: 2, correct: 2, wrong: 0 }, { measure: 1, total: 1, correct: 0, wrong: 1 },
  ] });
  const a = make(), b = make();
  const tips = weaknesses([{ id: 'newer', rounds: [b] }, { id: 'older', rounds: [a] }]);
  assert.equal(tips.length, 1, 'avoid a redundant card about general left-hand accuracy');
  const [tip] = tips;
  assert.deepEqual([tip.kind, tip.hand, tip.from, tip.to, tip.focus], ['leftLeap', 'left', 0, 1, 1]);
  assert.equal(tip.id, 'newer');
  assert.match(tip.evidence, /2 of 4 left-hand jumps .* across 2 pieces/);
});

test('the coach separates late timing from accuracy, ignores silence and excludes uncertain or simplified rounds', () => {
  const timed = (single = false) => createRhythm(score, { to: 0, single });
  const blank = timed();
  blank.finish();
  assert.equal(blank.skills, undefined);
  const simplified = timed(true);
  simplified.press(60, 0);
  simplified.finish();
  assert.equal(simplified.skills, undefined);
  const unclear = timed();
  unclear.press(60, 0);
  unclear.uncertain([62], 1);
  unclear.finish();
  assert.equal(unclear.skills, undefined);

  const late = () => {
    const rhythm = timed();
    rhythm.press(60, 0.21);
    assert.equal(rhythm.skills, undefined);
    rhythm.press(62, 1.21);
    rhythm.press(64, 2);
    const { onTime, hardest } = rhythm.finish();
    assert.deepEqual(rhythm.skills.find(s => s.kind === 'right'), { kind: 'right', total: 3, errors: 0 });
    return readAttempt({ ...firstBar(), mode: 'rhythm', skills: rhythm.skills, bars: rhythm.bars, hardest, correct: onTime });
  };
  const [tip] = weaknesses([{ id: 'first', rounds: [late(), late()] }]);
  assert.equal(tip.kind, 'late');
  assert.equal(tip.mode, 'rhythm');
  assert.match(tip.evidence, /4 of 6 completed timed steps landed late/);
});

test('timed omissions can be located on a written staff but wrong keys cannot be assigned to a playing hand', () => {
  const round = createRhythm(score, { from: 4, to: 4 });
  for (const { notes, time } of round.targets) round.press(notes.find(n => n.hand === 'right').midi, time);
  round.finish();
  const summary = kind => round.skills.find(s => s.kind === kind);
  assert.equal(summary('leftPart').errors, 3);
  assert.equal(summary('rightPart').errors, 0);
  assert.equal(summary('together').errors, 3);
  assert.equal(summary('early'), undefined);
  const practice = createPractice(score, { from: 4, to: 4 });
  practice.press(40);
  while (!practice.done) practice.press(practice.remaining[0].midi);
  assert.deepEqual(practice.skills, [{ kind: 'together', total: 3, errors: 1, focus: 4, from: 4 }]);
});

test('a corrected note can earn timing credit without hiding the wrong key', () => {
  const round = createRhythm(score, { to: 0 });
  round.press(62, 0);
  for (const { notes, time } of round.targets) round.press(notes[0].midi, time);
  const { onTime, hardest } = round.finish();
  assert.equal(onTime, round.total);
  const saved = readAttempt({ ...firstBar(), mode: 'rhythm', skills: round.skills, bars: round.bars, hardest, correct: onTime });
  assert.equal(saved.skills.find(s => s.kind === 'right').errors, 1);
  assert.ok(saved.skills.filter(s => ['early', 'late'].includes(s.kind)).every(s => !s.errors));
});

test('a chord gets one vote for its written hand and a shared key gives no evidence about either hand', () => {
  const notes = score.steps.at(-1).notes;
  const counter = createSkillCounter();
  const chord = notes.map(n => ({ ...n, hand: /** @type {const} */ ('right') }));
  counter.observe(chord, true);
  assert.equal(counter.summary().find(s => s.kind === 'rightChord').errors, 1);
  const shared = createSkillCounter();
  shared.observe([chord[0], { ...chord[0], hand: 'left' }], true, 'onTime');
  assert.deepEqual(shared.summary().map(s => s.kind), ['early', 'late']);
});

test('legacy records provide only measured first-try counts for a known hand', () => {
  const older = () => readAttempt({ ...firstBar(), hand: 'right', skills: undefined });
  const rounds = [older(), older()];
  assert.equal(weaknesses([{ id: 'a', rounds }])[0].kind, 'right');
  const changes = /** @type {const} */ ([{ hand: 'both' }, { mode: 'manual' }, { run: { single: true, best: 0, points: 0 } }]);
  for (const change of changes) {
    assert.deepEqual(weaknesses([{ id: 'a', rounds: rounds.map(r => ({ ...r, ...change })) }]), []);
  }
});

test('history retains known skill summaries and recall flags, rejecting malformed or ineligible data', () => {
  const saved = { ...firstBar(), review: /** @type {const} */ (true) };
  assert.deepEqual(readHistory([saved]), [saved]);
  const [sample] = saved.skills;
  assert.deepEqual(readAttempt({ ...saved, skills: [{ ...sample, pitches: [60] }] }), saved);
  for (const skills of [[], [null], [sample, sample], [{ ...sample, kind: 'arbitrary' }],
    [{ ...sample, kind: 'early' }], [{ ...sample, total: 8 }], [{ ...sample, errors: 2 }],
    [{ ...sample, focus: 1 }], [{ ...sample, from: -1 }]]) {
    assert.throws(() => readAttempt({ ...saved, skills }), HistoryError);
  }
  for (const change of [
    { review: false }, { review: 1 }, { hand: 'left' },
    { mode: 'rhythm', run: { single: true, points: 0, best: 0 } },
    { mode: 'manual', bars: [], rating: 'clean', total: 1, correct: 1 },
  ]) assert.throws(() => readAttempt({ ...saved, ...change }), HistoryError);
});
