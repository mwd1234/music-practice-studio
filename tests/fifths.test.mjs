import test from 'node:test';
import assert from 'node:assert/strict';
import { circle, keyDetails, neighbor, quizQuestions, quizTopics, respell, signatureName, slot, voicing } from '../app/js/music/fifths.js';
import { midiOf } from '../app/js/music/pitch.js';

test('all signatures include the right spellings, relative keys and diatonic triads', () => {
  const major = 'C♭ G♭ D♭ A♭ E♭ B♭ F C G D A E B F♯ C♯'.split(' ');
  const minor = 'A♭ E♭ B♭ F C G D A E B F♯ C♯ G♯ D♯ A♯'.split(' ');
  for (let n = -7; n <= 7; n++) {
    for (const isMinor of [false, true]) {
      const key = keyDetails(n, isMinor);
      assert.equal(key.tonic, (isMinor ? minor : major)[n + 7]);
      assert.equal(key.relative, keyDetails(n, !isMinor).name);
      assert.equal(key.signs.length, Math.abs(n));
      assert.equal(new Set(key.scale.map(note => note.letter)).size, 7);
      const offsets = key.scale.map(note => (midiOf(note) - midiOf(key.scale[0]) + 12) % 12);
      assert.deepEqual(offsets, isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]);
      assert.deepEqual(key.triads.map(c => c.numeral), (isMinor ? 'i ii° III iv v VI VII' : 'I ii iii IV V vi vii°').split(' '));
      for (const { notes, quality } of key.triads) {
        const { midis } = voicing(notes);
        assert.deepEqual(midis.map(m => m - midis[0]),
          quality === 'major' ? [0, 4, 7] : quality === 'minor' ? [0, 3, 7] : [0, 3, 6]);
        for (const rotation of [1, 2]) {
          const inverted = voicing(notes, rotation).midis;
          assert.equal(inverted[0] % 12, midis[rotation] % 12);
          assert.equal(inverted.every(m => m >= 48 && m <= 72), true);
          assert.deepEqual(inverted.toSorted((a, b) => a - b), inverted);
        }
      }
    }
  }
  assert.deepEqual(keyDetails(-7).signs, 'B♭ E♭ A♭ D♭ G♭ C♭ F♭'.split(' '));
  assert.deepEqual(keyDetails(7).signs, 'F♯ C♯ G♯ D♯ A♯ E♯ B♯'.split(' '));
  assert.equal(signatureName(-1), '1 flat');
  assert.equal(signatureName(6), '6 sharps');
  assert.throws(() => keyDetails(8), RangeError);
});

test('the wheel closes after twelve fifths and all enharmonic pairs sound the same', () => {
  assert.equal(new Set(circle.map(slot)).size, 12);
  for (let fifths = -7; fifths <= 7; fifths++) {
    for (const minor of [false, true]) {
      const key = keyDetails(fifths, minor);
      const alt = respell(fifths);
      if (alt !== null) {
        assert.equal(slot(alt), slot(fifths));
        assert.equal(respell(alt), fifths);
        assert.deepEqual(voicing(key.triads[0].notes).midis, voicing(keyDetails(alt, minor).triads[0].notes).midis);
      }
      for (const direction of [1, -1]) {
        let n = fifths;
        for (let i = 0; i < 12; i++) {
          const next = neighbor(n, direction);
          const difference = midiOf(keyDetails(next, minor).scale[0]) - midiOf(keyDetails(n, minor).scale[0]);
          assert.equal((difference + 24) % 12, direction > 0 ? 7 : 5);
          n = next;
        }
        assert.equal(slot(n), slot(fifths));
      }
    }
  }
});

test('five-question quizzes have distinct options and isolated triads match their ear answers', () => {
  let seed = 1;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (const topic of quizTopics.keys()) for (let i = 0; i < 25; i++) {
    const questions = quizQuestions(topic, random);
    assert.equal(questions.length, 5);
    for (const { choices, answer, sound } of questions) {
      assert.ok(choices.includes(answer));
      assert.equal(new Set(choices).size, choices.length);
      assert.equal(choices.length, topic === 4 ? 3 : 4);
      if (topic === 4) {
        const [root, third, fifth] = sound;
        assert.equal(answer, fifth - root === 6 ? 'diminished' : third - root === 3 ? 'minor' : 'major');
      } else assert.equal(sound, undefined);
    }
  }
});
