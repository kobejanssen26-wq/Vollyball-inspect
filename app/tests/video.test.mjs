import test from 'node:test';
import assert from 'node:assert/strict';
import { VirtualVideo, seekTo } from '../js/engine/video.js';

test('VirtualVideo: de klok loopt met het afspeeltempo, springt en stopt aan het einde', async () => {
  const realNow = performance.now.bind(performance);
  let fake = 1000;
  performance.now = () => fake;
  try {
    const v = new VirtualVideo({ width: 720, height: 1280, duration: 10 });
    assert.equal(v.currentTime, 0);
    assert.equal(v.paused, true);
    v.currentTime = 4;
    assert.equal(v.currentTime, 4);
    await v.play();
    fake += 2000;
    assert.ok(Math.abs(v.currentTime - 6) < 1e-9);
    assert.equal(v.paused, false);
    v.playbackRate = 2;                                   // dubbele snelheid telt vanaf nu
    fake += 1000;
    assert.ok(Math.abs(v.currentTime - 8) < 1e-9);
    v.pause();
    fake += 5000;
    assert.ok(Math.abs(v.currentTime - 8) < 1e-9);        // op pauze loopt de klok niet door
    await v.play();
    fake += 10000;
    assert.equal(v.currentTime, 10);                       // niet voorbij het einde
    assert.equal(v.ended, true);
    assert.equal(v.paused, true);
    v.currentTime = -3; assert.equal(v.currentTime, 0);    // binnen de grenzen blijven
    v.currentTime = 99; assert.equal(v.currentTime, 10);
  } finally { performance.now = realNow; }
});

test('VirtualVideo: seekTo wacht op de seeked-gebeurtenis en zet de tijd', async () => {
  const v = new VirtualVideo({ width: 640, height: 360, duration: 30 });
  let seeked = 0;
  v.addEventListener('seeked', () => seeked++);
  await seekTo(v, 12.5, 1000);
  assert.equal(v.currentTime, 12.5);
  assert.ok(seeked >= 1);
  await seekTo(v, 100, 1000);                              // voorbij het einde: vlak voor het einde
  assert.ok(v.currentTime > 29.9 && v.currentTime < 30);
});
