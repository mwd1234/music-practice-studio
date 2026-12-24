import { $, html, svg } from './dom.js';
import { observeExpression } from '../engine/expression.js';

/** @typedef {ReturnType<ReturnType<typeof observeExpression>['finish']>} Report */

const topics = [
  { key: 'duration', name: 'Note length', title: 'Give each note its time',
    idea: 'Count through the end of each note. A tie carries one sound across the next beat or bar line.',
    try: 'Leave the pedal up. Count aloud, hold the key for its written value, then lift exactly where a rest starts.',
    need: 'Hold and release on-screen keys or use MIDI. Only complete, measured holds count.' },
  { key: 'touch', name: 'Articulation', title: 'Connect or separate',
    idea: 'Legato joins one sound to the next. Staccato leaves a clear space while keeping the beat steady.',
    try: 'Play a single line without pedal. First lift each finger as the next key goes down. Repeat with a small silence between notes.',
    need: 'Play adjacent single notes in the same hand on screen or via MIDI. Chords, rests and repeated keys are skipped.' },
  { key: 'dynamics', name: 'Dynamics', title: 'Shape a phrase',
    idea: 'Piano (p) means soft and forte (f) means loud. A crescendo grows louder and a diminuendo grows softer.',
    try: 'Play the passage quietly. Repeat with a gradual swell toward the phrase’s high point, then ease back without slowing down.',
    need: 'Use a velocity-sensitive MIDI keyboard. Velocity measures attack strength on a scale of 1 to 127.' },
  { key: 'balance', name: 'Balance', title: 'Bring out one voice',
    idea: 'Choose which voice the listener should follow. This exercise brings out the highest note. A melody can also sit below it.',
    try: 'Find a chord and sing the top note. Play the whole chord gently, giving the top key a little more speed. Can you still hear that line?',
    need: 'Play a complete chord with velocity-sensitive MIDI. Turn off the highest-note-only option for this exercise.' },
  { key: 'pedal', name: 'Pedaling', title: 'Clear the harmony',
    idea: 'The right pedal lets notes ring after your fingers lift. Changing it with the harmony can keep chords clear and connected.',
    try: 'Play a chord and press the pedal. At the next harmony, play the keys, lift the pedal and press it again while holding the new keys.',
    need: 'A MIDI sustain pedal sends CC64. Try one press and release during the passage.' },
];

const times = n => n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times';
const location = spot => 'measure ' + spot.measure + ', beat ' + Number(spot.beat.toFixed(2));

/** @param {Report} report */
function observations(report) {
  const { duration: d, touch: t, dynamics: v, balance: b, pedal: p } = report;
  const spot = d.firstShort;
  const most = Math.max(t.connected, t.detached, t.overlap);
  const [soft, loud] = v.contrast;
  return {
    duration: {
      brief: d.median + '% held',
      line: 'The median hold was ' + d.median + '% of the written length across ' + d.count + (d.count === 1 ? ' release.' : ' releases.'),
      tip: spot ? 'Try a longer hold at ' + location(spot) +
        ' with your ' + spot.hand + ' hand. This key came up before 80% of its value.'
        : d.long ? 'You held ' + d.long + ' past 120% of the written length. Try lifting with the beat.'
        : 'Your measured holds stayed within 20% of their written lengths. Try the same passage with a lighter touch.',
      bars: [['Written', 100, 150], ['Held', d.median, 150]],
    },
    touch: {
      brief: t.connected + '/' + t.count + ' joined',
      line: t.connected + ' connected, ' + t.detached + ' separated, ' + t.overlap + ' overlapping. A lift within 80 ms of the next press counts as connected.',
      tip: most === t.detached ? 'For smoother playing, keep the first key down until the next finger is ready.'
        : most === t.overlap ? 'Listen for notes blurring together. Lift the first key as the next one sounds.'
        : 'Your fingers made a close handoff. Try a more detached version and listen for the contrast.',
      bars: [['Joined', t.connected, t.count], ['Space', t.detached, t.count], ['Overlap', t.overlap, t.count]],
    },
    dynamics: {
      brief: v.count < 2 ? '1 strike' : v.low === v.high ? 'Even attack' : v.low + '–' + v.high,
      line: 'Your MIDI velocity ' + (v.low === v.high ? 'was ' + v.low : 'ranged from ' + v.low + ' to ' + v.high)
        + ' across ' + v.count + (v.count === 1 ? ' key.' : ' keys.'),
      tip: soft ? 'Average velocity was ' + soft.average + ' at ' + soft.mark + ' and ' + loud.average + ' at ' + loud.mark + '. ' +
        (soft.average < loud.average ? 'You brought out the louder marking. Try keeping the pulse steady through the change.'
          : 'Try a gentler attack at ' + soft.mark + ' to hear the contrast.')
        : v.low === v.high ? 'Try soft and strong attacks. If the reading stays fixed, check the keyboard’s touch setting.'
        : 'Listen for an even change in volume. A wide range alone can also come from isolated accents.',
      bars: soft ? [[soft.mark, soft.average, 127], [loud.mark, loud.average, 127]] : [['Lowest', v.low, 127], ['Highest', v.high, 127]],
    },
    balance: {
      brief: b.leading + '/' + b.count + ' led',
      line: 'The highest key led in ' + b.leading + ' of ' + b.count + (b.count === 1 ? ' chord.' : ' chords.') +
        ' Its average MIDI velocity was ' + (b.difference ? Math.abs(b.difference) + (b.difference > 0 ? ' above' : ' below') : 'level with') + ' the strongest supporting note.',
      tip: b.firstQuiet ? 'At ' + location(b.firstQuiet) + ', play the top voice alone, then add the other notes as softly as you can.'
        : 'Now try bringing out a lower voice while the top note stays quiet.',
      bars: [['Top led', b.leading, b.count], ['Other', b.count - b.leading, b.count]],
    },
    pedal: {
      brief: p.coverage + '% down',
      line: 'Pedal down for ' + p.coverage + '% of this pass. ' + (p.lifts ? 'You lifted ' + times(p.lifts) + '.' : 'No lift detected.'),
      tip: p.marked ? p.aligned + ' of ' + p.marked + ' written pedal cues matched within 300 ms. Listen for a clear change of harmony.'
        : 'No pedal cues were marked here. Repeat without pedal first, then add it only where the sound needs a longer connection.',
      bars: [['Down', p.coverage, 100], ['Up', 100 - p.coverage, 100]],
    },
  };
}

function icon(name) {
  return svg('svg', { class: 'icon', 'aria-hidden': 'true' }, svg('use', { href: '#i-' + name }));
}

/** @param {{elapsed:()=>number, passage:()=>{score:import('../music/song.js').Score,
 * range:{from:number,to:number}, label:string}, mic:()=>boolean}} controls */
export function createExpression({ elapsed, passage, mic }) {
  const dialog = $('expressionDialog');
  /** @type {ReturnType<typeof observeExpression>|null} */
  let observer = null;
  /** @type {Report|null} */
  let result = null;
  let review = false, selected = 0, focus = 0, recapFocus = 0;

  function entry(id, open) {
    const button = html('button', { id, type: 'button', onclick: open }, icon('pulse'),
      html('strong', {}, 'Musicality'), html('span'), icon('arrow'));
    button.setAttribute('aria-haspopup', 'dialog');
    return button;
  }
  const setup = entry('expressionGuide', () => open(false));
  const recap = entry('expressionReview', () => open(true));
  $('expressionSetup').append(setup);
  $('expressionResult').append(recap);
  setup.querySelector('span').textContent = 'Choose a focus';

  const range = html('span', { className: 'expressionRange' });
  const close = html('button', { className: 'iconBtn', type: 'button', onclick: () => dialog.close() }, icon('close'));
  close.setAttribute('aria-label', 'Close musicality');
  const body = html('div', { className: 'expressionLesson' });
  body.setAttribute('aria-live', 'polite');
  const buttons = topics.map(({ name }, i) => html('button', {
    type: 'button', onclick: () => { selected = i; render(); },
  }, html('strong', {}, name), html('small')));
  const menu = html('div', { className: 'expressionTopics' }, ...buttons);
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', 'Musical skills');
  const apply = html('button', { id: 'expressionApply', className: 'primary', type: 'button', onclick() {
    focus = recapFocus = selected;
    setup.querySelector('span').textContent = topics[focus].name;
    recap.querySelector('span').textContent = 'Next · ' + topics[focus].name;
    dialog.close();
  } });
  const limits = html('p', { className: 'expressionLimits' });
  dialog.append(html('div', { className: 'dialogHead' }, html('div', {},
    html('h2', { id: 'expressionTitle' }, 'Musicality'), range), close),
    html('div', { className: 'expressionBody' }, menu, body),
    html('div', { className: 'expressionFoot' }, limits, apply));

  function render() {
    const details = review && result ? observations(result) : null;
    buttons.forEach((button, i) => {
      const { key } = topics[i];
      button.setAttribute('aria-pressed', String(i === selected));
      button.querySelector('small').textContent = details && result[key].count ? details[key].brief : '';
    });
    const topic = topics[selected];
    body.replaceChildren(html('h3', {}, topic.title));
    if (details && result[topic.key].count) {
      const detail = details[topic.key];
      const chart = html('div', { className: 'expressionChart' });
      chart.setAttribute('aria-hidden', 'true');
      for (const [name, value, scale] of detail.bars) {
        const bar = html('i');
        bar.style.width = Math.min(100, value / scale * 100) + '%';
        chart.append(html('span', {}, name), html('div', {}, bar));
      }
      body.append(chart, html('p', {}, detail.line), html('p', { className: 'expressionTry' }, detail.tip));
    } else {
      body.append(html('p', {}, topic.idea), html('p', { className: 'expressionTry' }, topic.try), html('p', { className: 'expressionNeed' }, topic.need));
    }
    apply.textContent = 'Focus on ' + topic.name.toLowerCase();
  }

  function open(after) {
    review = after;
    selected = after ? recapFocus : focus;
    const { label } = passage();
    range.textContent = (review ? 'Last pass · ' : '') + label;
    limits.textContent = mic() ? 'The mic checks attacks. Expression readings come only from on-screen keys and MIDI. At an acoustic piano, use the listening exercises.'
      : 'Use touch for holds and articulation. MIDI adds dynamics, balance and pedal. These readings stay out of your score and history.';
    render();
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  return {
    start(round, rate) {
      const { score, range } = passage();
      observer = observeExpression(score, range, round, rate);
      result = null;
    },
    press(id, midi, velocity, at, notes, kind) { observer?.press(id, midi, velocity, at, notes, kind); },
    lift(id) { observer?.lift(id, elapsed()); },
    pedal(channel, down) { observer?.pedal(channel, down, elapsed()); },
    finish() {
      result = observer.finish();
      const measured = topics.findIndex(topic => result[topic.key].count);
      recapFocus = result[topics[focus].key].count || measured < 0 ? focus : measured;
      const topic = topics[recapFocus];
      recap.querySelector('span').textContent = measured < 0 ? 'Listening exercises'
        : topic.name + ' · ' + observations(result)[topic.key].brief;
    },
    stop() { observer = null; },
  };
}
