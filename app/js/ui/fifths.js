import { macBeta, paired, savedHere } from '../studio-mode.js';
import { $, html, svg } from './dom.js';
import { circle, keyDetails, neighbor, quizQuestions, quizTopics, respell, signatureName, slot, triadInPiece, voicing } from '../music/fifths.js';
import { isBlackKey, midiOf } from '../music/pitch.js';
import { renderSignature } from '../notation/render.js';
import { mergeFifths, readFifths } from '../fifths-progress.js';
import { sharedFifths } from '../library.js';
import { accountId } from '../account.js';
import { accountKey, fifthsKey } from '../account-key.js';
import { createChordCheck } from './chord-check.js';

/** @typedef {ReturnType<typeof keyDetails>} Key */
const group = (className, ...children) => html('div', { className }, ...children);
const paragraph = text => html('p', {}, text);
const icon = name => svg('svg', { class: 'icon', 'aria-hidden': 'true' }, svg('use', { href: '#i-' + name }));
const button = (text, onclick, className = '') => html('button', { className, type: 'button', onclick }, text);
const pressed = (button, value) => { button.setAttribute('aria-pressed', String(value)); return button; };

/** @param {{current:()=>{score:import('../music/song.js').Score, measure:number},
 * mic:ReturnType<typeof import('./listening.js').createListening>,
 * practice:(measure:number)=>void, hear:(midis:number[])=>void}} controls */
export function createFifths({ current, practice, hear, mic }) {
  const playChord = createChordCheck({ mic, hear, piano });
  const dialog = $('fifthsDialog');
  const body = group('fifthsBody');
  const heading = html('h2', { id: 'fifthsTitle' }, 'Circle of fifths');
  const close = button(icon('close'), () => dialog.close(), 'iconBtn');
  close.setAttribute('aria-label', 'Close circle of fifths');
  const tabs = group('fifthsTabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Study the circle');
  dialog.append(group('fifthsTop', group('fifthsHeading', heading, close), tabs), body);
  let fifths = 0, minor = false, degree = 0, inversion = 0;
  let mode = 0, pieceKey = 0, showingScale = false;
  let refreshMarks = () => {};
  const { progress, location, sync } = studyRecord(() => refreshMarks());
  function show(index) {
    mode = index;
    refreshMarks = () => {};
    [...tabs.children].forEach((tab, i) => pressed(tab, i === index));
    if (!mode) explore();
    else if (mode === 1) lessons();
    else quiz();
    dialog.scrollTop = 0;
  }
  ['Explore', 'Lessons', 'Quiz'].forEach((name, i) => tabs.append(button(name, () => show(i))));
  function select(next, isMinor = minor, chord = 0) {
    fifths = next;
    minor = isMinor;
    degree = chord;
    inversion = 0;
    if (mode === 0) explore();
    else { showingScale = false; show(0); }
  }
  $('openFifths').onclick = () => {
    const { score, measure } = current();
    const source = score.measures[measure]?.key;
    pieceKey = fifths = Number.isInteger(source) && Math.abs(source) <= 7 ? source : 0;
    minor = false;
    showingScale = false;
    degree = inversion = 0;
    lesson = -1;
    show(0);
    dialog.showModal();
    sync();
  };

  function explore() {
    const active = document.activeElement?.id;
    const key = keyDetails(fifths, minor);
    const side = group('fifthsCircle', group('fifthsLegend', html('span', {}, 'Outer · Major'), html('span', {}, 'Inner · Minor')),
      makeWheel(key, select));
    const move = direction => {
      const destination = neighbor(fifths, direction);
      const label = keyDetails(destination, minor).tonic;
      const control = button(direction > 0 ? 'Fifth up · ' + label + ' →' : '← ' + label + ' · Fourth up',
        () => select(destination), 'fifthsMove');
      control.id = direction > 0 ? 'fifthUp' : 'fourthUp';
      return control;
    };
    side.append(group('fifthsMoves', move(-1), move(1)));
    const source = button('Piece signature · ' + signatureName(pieceKey), () => select(pieceKey, false), 'fifthsSource');
    source.id = 'fifthsSource';
    source.title = 'Use the signature at the current measure. The tonal center may be major or minor.';
    side.append(source);

    const chord = key.triads[degree];
    const { midis, names } = showingScale ? voicing([...key.scale, key.scale[0]]) : voicing(chord.notes, inversion);
    const checks = group('fifthsKeyInfo', html('h3', { id: 'fifthsKey', ariaLive: 'polite' }, key.name),
      html('strong', {}, signatureName(fifths) + (key.signs.length ? ' · ' + key.signs.join(' ') : '')));
    const relative = button('Relative · ' + key.relative, () => select(fifths, !minor), 'fifthsLink');
    relative.id = 'fifthsRelative';
    checks.append(relative);
    const other = respell(fifths);
    if (other !== null) {
      const toggle = button('Spell as ' + keyDetails(other, minor).tonic, () => select(other, minor, degree), 'fifthsLink');
      toggle.id = 'fifthsRespelled';
      checks.append(toggle);
    }
    const info = group('fifthsDetail', group('fifthsSignature', checks, printedSignature(fifths)));
    const degrees = group('fifthsDegrees');
    const chords = group('fifthsChords');
    for (const [i, item] of key.triads.entries()) {
      degrees.append(html('span', {}, html('small', {}, String(i + 1)), key.names[i]));
      const choice = button(item.label, () => { degree = i; inversion = 0; showingScale = false; explore(); });
      choice.prepend(html('small', {}, item.numeral));
      choice.id = 'fifthsDegree' + i;
      choice.setAttribute('aria-label', 'Degree ' + (i + 1) + ' · ' + key.names[i] + ' ' + item.quality);
      chords.append(pressed(choice, i === degree && !showingScale));
    }
    const hearChord = button('Hear chord', () => hear(midis), 'primary');
    hearChord.id = 'fifthsHear';
    hearChord.prepend(icon('speaker'));
    const invert = button(['Root position','First inversion','Second inversion'][inversion],
      () => { inversion = (inversion + 1) % 3; explore(); }, 'fifthsLink');
    invert.id = 'fifthsInvert';
    invert.prepend(icon('restart'));
    invert.title = 'Move the lowest note to the top';
    const scale = button(showingScale ? 'Back to chord' : 'Show scale on piano', () => {
      showingScale = !showingScale;
      explore();
    }, 'fifthsLink');
    scale.id = 'fifthsScale';
    const tones = showingScale ? group('fifthsTones', html('strong', {}, 'Scale · One octave'))
      : group('fifthsTones', html('strong', {}, key.names[degree] + ' ' + chord.quality), html('span', {}, names.join(' · ')));
    tones.setAttribute('aria-live', 'polite');
    info.append(group('fifthsMoves', html('h4', {}, minor ? 'Natural minor scale' : 'Major scale'), scale), degrees,
      html('h4', {}, 'Triads · Pick a chord'), chords, tones, piano(midis, names, midiOf(showingScale ? key.scale[0] : chord.notes[0])));
    if (showingScale) info.append(paragraph('Gold marks the tonic. Start there and find each scale note on your piano.'),
      paragraph(minor ? 'Steps · Whole, half, whole, whole, half, whole, whole.' : 'Steps · Whole, whole, half, whole, whole, whole, half.'));
    else {
      const play = button('Play on my piano', () => playChord(fifths, minor, degree, inversion), 'fifthsPlay');
      play.id = 'fifthsTryPiano';
      play.setAttribute('aria-haspopup', 'dialog');
      play.prepend(icon('mic'));
      info.append(group('fifthsMoves', invert, hearChord), play,
        paragraph('Gold marks the chord root. Use your mic to check all three keys together.'));
    }
    const { score, measure } = current();
    const match = !showingScale && triadInPiece(score, names, measure);
    if (match) {
      const jump = button('Practice measure ' + match.number, () => {
        dialog.close();
        practice(match.measure);
      }, 'fifthsLink');
      jump.id = 'fifthsPractice';
      jump.append(icon('arrow'));
      info.append(group('fifthsMatch', html('strong', {}, 'In this piece · Beat ' +
        Number(match.beat.toFixed(2)) + ' · ' + match.bass + ' lowest'), jump));
    }
    body.replaceChildren(group('fifthsExplorer', side, info));
    if (active && body.querySelector('#' + CSS.escape(active))) $(active).focus({ preventScroll: true });
  }

  let lesson = -1;
  function lessons() {
    if (lesson === -1) lesson = Math.max(0, chapters.findIndex((_, i) => !progress.completed.includes(i)));
    const chapter = chapters[lesson];
    const selectLesson = i => {
      lesson = i;
      lessons();
      dialog.scrollTop = 0;
      $('fifthsChapter').focus({ preventScroll: true });
    };
    const choices = group('fifthsContents');
    const jump = html('select', { id: 'fifthsJump' });
    jump.setAttribute('aria-label', 'Choose a lesson');
    const summary = html('span');
    const count = group('fifthsCount', summary, html('br'), location);
    const atPiano = html('span');
    refreshMarks = () => {
      summary.textContent = progress.completed.length + ' of ' + chapters.length + ' lessons complete' +
        (progress.played?.length ? ' · ' + progress.played.length + ' played' : '');
      atPiano.textContent = progress.played?.includes(lesson) ? '✓ Played on piano' : 'Play on my piano';
      chapters.forEach((part, i) => {
        const name = (progress.completed.includes(i) ? '✓ ' : (i + 1) + '. ') + part.title;
        choices.children[i].textContent = jump.options[i].textContent = name;
      });
      next.hidden = !progress.completed.includes(lesson);
    };
    chapters.forEach((_, i) => {
      const item = button('', () => selectLesson(i));
      if (lesson === i) item.setAttribute('aria-current', 'step');
      choices.append(item);
      jump.append(new Option('', String(i)));
    });
    jump.value = String(lesson);
    jump.onchange = () => selectLesson(jump.selectedIndex);

    const [fifths, minor, degree] = /** @type {[number,boolean,number]} */ (chapter.example);
    const example = button('Explore ' + keyDetails(fifths, minor).name, () => {
      select(fifths, minor, degree);
      tabs.querySelector('button').focus();
    }, 'fifthsLink');
    example.append(icon('arrow'));
    const play = button('', () => {
      playChord(fifths, minor, degree, chapter.inversion ?? 0, () => {
        progress.played ??= [];
        if (progress.played.includes(lesson)) return;
        progress.played.push(lesson);
        sync();
      });
    }, 'fifthsPlay');
    play.id = 'fifthsLessonPlay';
    play.setAttribute('aria-haspopup', 'dialog');
    play.append(icon('mic'), atPiano);
    const read = group('fifthsReading',
      html('h4', {}, 'Lesson ' + (lesson + 1) + ' of ' + chapters.length),
      html('h3', { id: 'fifthsChapter', tabIndex: -1 }, chapter.title),
      paragraph(chapter.idea),
      group('fifthsTry', html('strong', {}, 'At the piano'), paragraph(chapter.tryIt), example, play),
      html('h4', {}, 'Check your understanding'), html('strong', {}, chapter.question));
    const replies = group('fifthsReplies');
    const feedback = group('fifthsFeedback');
    feedback.setAttribute('role', 'status');
    const last = lesson === chapters.length - 1;
    const next = button(last ? 'Try a quiz' : 'Next lesson', () => {
      if (last) show(2);
      else selectLesson(lesson + 1);
    }, 'primary');
    next.id = 'fifthsNext';
    refreshMarks();
    // Move the right option so the first button isn't always the answer.
    const answers = chapter.answers.slice();
    answers.splice((lesson * 2 + 1) % answers.length, 0, answers.shift());
    for (const answer of answers) {
      const option = button(answer, () => {
        const right = answer === chapter.answers[0];
        option.dataset.answer = right ? 'correct' : 'incorrect';
        feedback.textContent = (right ? 'Correct. ' : 'Try again. ') + chapter.reason;
        if (right) {
          for (const item of replies.querySelectorAll('button')) item.disabled = true;
          if (!progress.completed.includes(lesson)) progress.completed.push(lesson);
          sync();
          next.focus();
        }
      });
      replies.append(option);
    }
    read.append(replies, feedback, next);
    body.replaceChildren(group('fifthsLessons', group('fifthsIndex', count, choices, jump), read));
  }

  let topic = 0, question = 0, score = 0, picked = '', heard = false;
  /** @type {ReturnType<typeof quizQuestions>} */
  let questions = [];
  function beginQuiz(next) {
    topic = next;
    questions = quizQuestions(topic);
    score = question = 0;
    picked = '';
    heard = false;
    quiz();
  }
  function quiz() {
    const strip = group('fifthsTopics', ...quizTopics.map((topicName, i) =>
      pressed(button(topicName, () => { if (topic !== i) beginQuiz(i); }), topic === i)));
    const task = group('fifthsTask');
    body.replaceChildren(group('fifthsQuiz', strip, task));
    const reset = button('New set', () => beginQuiz(topic), 'fifthsLink');
    const bestLabel = html('h4');
    refreshMarks = () => {
      const high = progress.best[topic];
      bestLabel.textContent = high === null ? 'Five questions' : 'Best · ' + high + '/5';
    };
    refreshMarks();
    task.append(group('fifthsMoves', group('fifthsBest', bestLabel, location), reset));
    if (!questions.length) questions = quizQuestions(topic);
    const current = questions[question];
    if (!current) {
      task.append(html('h3', {}, score + ' of 5 correct'),
        paragraph(score === 5 ? 'Perfect set. Try another topic to connect the ideas.'
          : 'Review the matching lesson or try another five.'),
        button('Try another set', () => beginQuiz(topic), 'primary'),
        button('Review lesson', () => { lesson = [3, 2, 6, 8, 11][topic]; show(1); }, 'fifthsLink'));
      return;
    }
    const status = group('fifthsCount', 'Question ' + (question + 1) + ' of 5 · ' + score + ' correct');
    const prompt = html('h3', { id: 'fifthsPrompt', tabIndex: -1 }, current.question);
    task.append(status, prompt);
    if (current.staff !== undefined || (topic === 0 && picked)) {
      const key = current.staff ?? circle.find(n => signatureName(n) === current.answer);
      task.append(printedSignature(key), html('span', { className: 'visuallyHidden' }, signatureName(key)));
    }
    const replies = group('fifthsReplies');
    if (current.sound) {
      const listen = button(heard ? 'Hear again' : 'Hear chord', () => {
        hear(current.sound);
        heard = true;
        if (!picked) for (const item of replies.querySelectorAll('button')) item.disabled = false;
        listen.textContent = 'Hear again';
      }, 'primary');
      listen.id = 'fifthsHearQuiz';
      task.append(listen);
    }
    const next = button(question === 4 ? 'See results' : 'Next question', () => {
      question++;
      picked = '';
      heard = false;
      quiz();
      body.querySelector('h3')?.focus();
    }, 'primary');
    next.id = 'fifthsNext';
    for (const choice of current.choices) {
      const item = button(choice, () => {
        if (picked) return;
        picked = choice;
        if (choice === current.answer) score++;
        if (question === 4) {
          progress.best[topic] = Math.max(score, progress.best[topic] ?? 0);
          sync();
        }
        quiz();
        $('fifthsNext').focus();
      });
      item.disabled = !!picked || (!!current.sound && !heard);
      if (picked && choice === current.answer) item.dataset.answer = 'correct';
      else if (picked && choice === picked) item.dataset.answer = 'incorrect';
      replies.append(item);
    }
    task.append(replies);
    if (picked) {
      const correct = picked === current.answer;
      const feedback = group('fifthsFeedback', html('strong', {}, correct ? 'Correct. ' : 'Answer · ' + current.answer + '. '), current.reason);
      feedback.setAttribute('role', 'status');
      task.append(feedback, next);
    }
  }
}

function studyRecord(refresh) {
  const key = accountKey(fifthsKey, accountId);
  const progress = readFifths({ completed: [], best: [] });
  const location = html('small', { id: 'fifthsStorage', role: 'status' });
  let latest = 0;

  function cache() {
    if (paired) return 'Offline · this tab only';
    try {
      const stored = localStorage.getItem(key);
      if (stored) Object.assign(progress, mergeFifths(progress, readFifths(JSON.parse(stored))));
    } catch { /* Ignore a damaged or unavailable copy. */ }
    try {
      localStorage.setItem(key, JSON.stringify(progress));
      if (accountId) return 'Saved here · reopen to sync';
      return macBeta ? 'Saved in this app' : 'Saved in this browser';
    } catch { return macBeta ? 'This session only' : 'This tab only'; }
  }

  // Never block a lesson on the server. Save locally before sending every
  // earned mark. Replies can arrive in any order, so merge into live state
  // and refresh labels only, keeping the current answer and focus intact.
  async function sync() {
    const request = ++latest;
    const fallback = cache();
    location.textContent = sharedFifths ? 'Syncing…' : fallback;
    refresh();
    if (!sharedFifths) return;
    const earned = progress.completed.length || progress.played?.length || progress.best.some(n => n !== null);
    try {
      const saved = await sharedFifths(earned ? progress : undefined);
      Object.assign(progress, mergeFifths(progress, saved));
      cache();
      if (request === latest) location.textContent = accountId ? 'Synced to your account' : savedHere;
      refresh();
    } catch {
      if (request === latest) location.textContent = fallback;
    }
  }
  return { progress, location, sync };
}

const polar = (r, degrees) => [200 + r * Math.sin(degrees * Math.PI / 180), 200 - r * Math.cos(degrees * Math.PI / 180)];

function sector(radius, outer, angle) {
  return 'M' + polar(outer, angle - 15) + ' A' + outer + ' ' + outer + ' 0 0 1 ' + polar(outer, angle + 15) +
    ' L' + polar(radius, angle + 15) + ' A' + radius + ' ' + radius + ' 0 0 0 ' + polar(radius, angle - 15) + ' Z';
}

function wheelText(text, radius, angle, className) {
  const [x, y] = polar(radius, angle);
  return svg('text', { x, y, 'text-anchor': 'middle', dy: '.33em', class: className }, text);
}

/** @param {Key} key @param {(fifths:number,minor:boolean)=>void} select */
function makeWheel(key, select) {
  const wheel = svg('svg', { id: 'fifthsWheel', viewBox: '0 0 400 400', role: 'group', 'aria-label': 'Major outer ring and minor inner ring. Use left and right to move, up or down to switch rings.' });
  const active = slot(key.fifths);
  for (const [i, normal] of circle.entries()) {
    // Prefer the adjacent spelling across the overlap near six accidentals.
    const n = active === i ? key.fifths
      : slot(active + 1) === i ? neighbor(key.fifths, 1)
      : slot(active - 1) === i ? neighbor(key.fifths, -1) : normal;
    for (const minor of [false, true]) {
      const current = keyDetails(n, minor);
      const selected = active === i && minor === key.minor;
      const angle = 30 * i;
      const wedge = svg('g', { role: 'button', 'aria-label': current.name + ', ' + signatureName(n),
        tabindex: selected ? 0 : -1, 'aria-pressed': String(selected), class: minor ? 'minor' : 'major',
        'data-pair': String(active === i) },
        svg('path', { d: sector(minor ? 72 : 124, minor ? 124 : 195, angle) }),
        wheelText(current.tonic + (minor ? 'm' : ''), minor ? 97 : 146, angle, 'ringKey'));
      if (!minor) wedge.append(wheelText(n ? Math.abs(n) + (n < 0 ? '♭' : '♯') : '0', 177, angle, 'ringCount'));
      const activate = (to, inner) => {
        select(to, inner);
        $('fifthsWheel').querySelector('[aria-pressed=true]').focus({ preventScroll: true });
      };
      wedge.addEventListener('click', () => activate(n, minor));
      wedge.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
        if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Enter',' '].includes(e.key)) return;
        e.preventDefault();
        const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        activate(neighbor(n, delta), e.key === 'ArrowDown' || (e.key !== 'ArrowUp' && minor));
      });
      wheel.append(wedge);
    }
  }
  wheel.append(svg('circle', { cx: 200, cy: 200, r: 65, class: 'hub' }),
    wheelText(key.tonic, 11, 0, 'hubKey'), wheelText(key.minor ? 'MINOR' : 'MAJOR', 26, 180, 'hubMode'));
  return wheel;
}

/** @param {number} fifths */
function printedSignature(fifths) {
  // Use the score's own grand-staff engraving at a compact fixed height.
  const layout = /** @type {import('../notation/layout.js').Layout} */ ({ top: { upper: 26, lower: 112 }, height: 186 });
  const measure = /** @type {import('../music/song.js').ScoreMeasure} */ ({ key: fifths, clefs: { upper: 'treble', lower: 'bass' } });
  const { node } = renderSignature(layout, measure);
  node.classList.add('fifthsStaff');
  return node;
}

/** @param {number[]} midis @param {string[]} names @param {number} root */
function piano(midis, names, root) {
  const node = svg('svg', { class: 'fifthsKeys', viewBox: '0 0 420 98', role: 'img', 'aria-label': 'Piano keys from C3 to C5. Highlighted ' + names.join(', ') });
  const keys = Array.from({ length: 25 }, (_, i) => 48 + i);
  const whites = keys.filter(m => !isBlackKey(m));
  for (const midi of [...whites, ...keys.filter(isBlackKey)]) {
    const black = isBlackKey(midi);
    const x = 28 * whites.filter(m => m < midi).length - (black ? 9 : 0);
    const pos = midis.indexOf(midi);
    const selected = pos !== -1;
    const tonic = selected && midi % 12 === root % 12;
    const fill = tonic ? '#ffc861' : selected ? '#3c6de0' : black ? '#1c2d49' : '#fff';
    const width = black ? 18 : 28, height = black ? 59 : 97;
    node.append(svg('rect', { x, y: 0, width, height, rx: 3, fill, stroke: black ? '#14233d' : '#c5d1df' }));
    if (selected || midi === 60) node.append(svg('text', { x: x + width / 2, y: height - 10, 'font-size': black ? 12 : 14,
      'text-anchor': 'middle', fill: tonic ? '#503100' : selected ? '#fff' : '#65768a' }, selected ? names[pos] : 'C4'));
  }
  return node;
}

// Each chapter includes a concrete keyboard task and an independent checkpoint.
// The example button puts the exact key, mode and scale degree on the wheel.
const chapters = [
  {
    title: 'Find your way around',
    idea: 'Read the circle like a clock. The outside names major keys and the inside names their relative minors. Each pair uses the same key signature. The little number counts its sharps or flats.',
    tryIt: 'Find C at the top. Count five white-key letter names from C, including the first one. C, D, E, F, G. G sits one place clockwise. Its inner partner is E minor.',
    example: [0, false, 0],
    question: 'Which keys share the signature at twelve o’clock?',
    answers: ['C major and A minor', 'C major and C minor', 'G major and D minor'],
    reason: 'C major and A minor use the seven white keys. Their home notes are different.',
  },
  {
    title: 'Hear a perfect fifth',
    idea: 'A half step is the distance to the next piano key, black or white. A perfect fifth spans five letter names and seven half steps. Count the starting key as zero for half steps, but as one for letters.',
    tryIt: 'Find F and move seven half steps to the right to reach C. Now try B. Its perfect fifth is F♯. B to F natural is only six half steps, a diminished fifth.',
    example: [5, false, 0],
    question: 'Which note is a perfect fifth above E?',
    answers: ['B', 'B♭', 'A'],
    reason: 'The fifth letter starting on E is B, exactly seven piano keys higher.',
  },
  {
    title: 'Move in both directions',
    idea: 'One step clockwise moves up a perfect fifth. Counterclockwise moves down a perfect fifth, or up a perfect fourth if you choose the higher octave. A fourth spans four letter names and five half steps.',
    tryIt: 'Start at D. Locate the fifth above it and then the fourth above it. On the wheel these are the keys directly to either side of D. Use the arrows to check yourself.',
    example: [2, false, 0],
    question: 'One step counterclockwise from D lands on which key?',
    answers: ['G', 'A', 'C'],
    reason: 'G is five half steps above D. A lies clockwise from D.',
  },
  {
    title: 'Read sharp signatures',
    idea: 'From C, each clockwise step on the sharp side adds a sharp. The order is F, C, G, D, A, E, B. The signature applies to those letters in every octave unless the score marks an exception.',
    tryIt: 'Look at the little grand staff in A major. Read the three sharps in order. Move a half step above the last sharp, G♯, to find A. This shortcut gives the major key.',
    example: [3, false, 0],
    question: 'The signature shows F♯, C♯, G♯ and D♯. Which major key is it?',
    answers: ['E major', 'D major', 'A major'],
    reason: 'D♯ is the final sharp. A half step above D♯ is E.',
  },
  {
    title: 'Read flat signatures',
    idea: 'From C, going counterclockwise on the flat side adds flats in the reverse order, B, E, A, D, G, C, F. With two or more flats, the second-to-last flat names the major key.',
    tryIt: 'Find the signature with B♭, E♭ and A♭. The second-to-last flat is E♭, so the major key is E♭. Remember the exception with one flat. B♭ alone means F major or D minor.',
    example: [-3, false, 0],
    question: 'Which major key has B♭ and E♭ in its signature?',
    answers: ['B♭ major', 'E♭ major', 'F major'],
    reason: 'B♭ is the second-to-last flat when there are two.',
  },
  {
    title: 'Build a scale',
    idea: 'A whole step spans two half steps. In a major scale the pattern to the octave is whole, whole, half, whole, whole, whole, half. Give each scale degree its own letter.',
    tryIt: 'In Explore, read all seven scale names for D major. Find the half steps between degrees 3 and 4, then 7 and the higher tonic. Notice the white keys beside the two sharps.',
    example: [2, false, 0],
    question: 'Which half step connects degrees 3 and 4 in D major?',
    answers: ['F♯ to G', 'F to G', 'E to F♯'],
    reason: 'F♯ and G sit right beside one another. D major needs F♯ to keep the major pattern.',
  },
  {
    title: 'Compare relative and parallel keys',
    idea: 'A relative minor starts on degree 6 of the major scale, three half steps below the major tonic. Its natural minor steps are whole, half, whole, whole, half, whole, whole. The relative major starts on minor degree 3.',
    tryIt: 'Compare G major and E minor. Each uses F♯. Then find G minor. It starts on the same note as G major but has two flats. Keys with the same tonic are parallel.',
    example: [1, true, 0],
    question: 'Which key is the relative minor of F major?',
    answers: ['D minor', 'F minor', 'A minor'],
    reason: 'D is degree 6 in F major. Both signatures contain B♭.',
  },
  {
    title: 'Spell the same piano keys two ways',
    idea: 'The circle closes after twelve fifths on a standard piano. Near the bottom, some keys can have two signatures. B and C♭, F♯ and G♭, C♯ and D♭ are matching pairs called enharmonic equivalents.',
    tryIt: 'Select F♯ major. Use “Spell as G♭” to compare the scales. The keyboard positions match. The spellings change so each scale uses all seven letters once. E♯ uses the F key and C♭ uses the B key.',
    example: [6, false, 0],
    question: 'Which major signature sounds like C♯ major on a standard piano?',
    answers: ['D♭ major', 'C♭ major', 'B major'],
    reason: 'C♯ major uses seven sharps. D♭ major uses five flats on the same piano keys.',
  },
  {
    title: 'Build and recognize triads',
    idea: 'Start on any scale degree, skip a note, take one, skip another and take one more. The three notes form a triad. Count half steps above its root. Major uses 4 and 7, minor uses 3 and 7, diminished uses 3 and 6.',
    tryIt: 'In a major key the triads are I, ii, iii, IV, V, vi and vii°. Uppercase means major, lowercase means minor and ° marks a diminished triad. Inspect the seventh triad in C major and hear its narrow fifth.',
    example: [0, false, 6],
    question: 'What kind of triad do B, D and F make?',
    answers: ['Diminished', 'Major', 'Minor'],
    reason: 'D sits three half steps above B and F sits six above it.',
  },
  {
    title: 'Read harmony around the wheel',
    idea: 'In a major key, the home chord is I, the tonic. Its counterclockwise neighbor is IV, the subdominant. Its clockwise neighbor is V, the dominant. All three are major triads built from this key.',
    tryIt: 'Find E♭ major. Without changing keys, select IV in the triad row. Its root is A♭, the counterclockwise neighbor. Compare the three roots to the chord symbols in music you already play.',
    example: [-3, false, 3],
    question: 'What is the dominant triad in G major?',
    answers: ['D major', 'C major', 'E minor'],
    reason: 'D is degree 5 of G major, one clockwise step away. C is its IV chord.',
  },
  {
    title: 'Understand minor harmony',
    idea: 'Natural minor gives i, ii°, III, iv, v, VI and VII. A composer can raise degree 7 by a half step to create a leading tone that pulls toward the tonic. This produces harmonic minor and changes the v chord to a major V.',
    tryIt: 'Inspect v in A natural minor. Its notes are E, G and B. Find G♯ on your piano instead of G. This raised seventh would normally appear as an accidental in the music. The signature still has no sharps or flats.',
    example: [0, true, 4],
    question: 'In D minor, what raised seventh makes the dominant major?',
    answers: ['C♯', 'C', 'B♮'],
    reason: 'C♯ lies a half step below D. It forms the major third of the A major chord.',
  },
  {
    title: 'Invert a chord and train your ear',
    inversion: 1,
    idea: 'The root names a chord even when it is above the lowest note. A triad has three arrangements in close position. The root is lowest in root position, the third in first inversion and the fifth in second inversion.',
    tryIt: 'Choose a triad. Tap Root position to rotate its notes and watch the gold root change place. On your piano try the shape closest to where your hand already rests. Use Quiz → By ear to identify root-position triads.',
    example: [-1, false, 0],
    question: 'In the first inversion of the F major triad, which note is lowest?',
    answers: ['A', 'F', 'C'],
    reason: 'F major contains F, A and C. The third, A, is the bass in first inversion.',
  },
  {
    title: 'Apply it to a piece',
    idea: 'The Piece signature button shows the current measure’s signature. It gives you major and minor candidates. Look at the final bass note, the last chord and repeated resting points to decide which sounds like home. A piece may also change key or use a mode.',
    tryIt: 'To transpose for a singer, keep the same scale degrees and find them in the new key. Compare the same Roman numeral in each key. Neighboring keys share six scale notes, so many chord shapes change by only one key.',
    example: [2, false, 5],
    question: 'A vi chord in C major is A minor. What is vi after moving to D major?',
    answers: ['B minor', 'A minor', 'B major'],
    reason: 'Scale degree 6 is now B. Its diatonic triad contains B, D and F♯.',
  },
];
