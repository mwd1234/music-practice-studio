import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './open.mjs';

test('the circle can open a matching triad in an imported score, allowing octave doublings', async t => {
  const app = await launch();
  t.after(() => app.close());
  const { page, errors } = await app.open('smallPhone');
  page.setDefaultTimeout(8000);
  // First inversion, with a doubled root.
  const chord = ['E3', 'C4', 'G4', 'C5'].map(([letter, octave], i) =>
    `<note>${i ? '<chord/>' : ''}<pitch><step>${letter}</step><octave>${octave}</octave></pitch>
    <duration>4</duration><type>whole</type></note>`).join('');
  const xml = `<score-partwise><work><work-title>Triad example</work-title></work><part-list/><part id="P1">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    ${chord}</measure></part></score-partwise>`;
  await page.tap('#library');
  await page.setInputFiles('#file', { name: 'chord.xml', mimeType: 'application/xml', buffer: Buffer.from(xml) });
  await page.waitForSelector('#title:text("Triad example")');
  await page.tap('#learn');
  await page.tap('#openFifths');
  assert.match(await page.textContent('.fifthsMatch'), /Beat 1 · E lowest/);
  await page.tap('#fifthsDegree1');
  assert.equal(await page.isVisible('#fifthsPractice'), false);
  await page.tap('#fifthsDegree0');
  await page.tap('#fifthsInvert');
  await page.tap('#fifthsPractice');
  await page.waitForSelector('body.learning .pkey.lit');
  assert.equal(await page.locator('.pkey.lit').count(), 4);
  assert.equal(await page.textContent('#lessonRange'), 'Measure 1');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.deepEqual(errors, []);
});
