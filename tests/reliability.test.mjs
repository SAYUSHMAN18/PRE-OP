import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  finalAudioSources,
  speechSources,
  audioCoversVideo,
  highlightedTranscript,
} from '../public/bike-review.js';
import { clipNeedsReview } from '../public/flow.js';
import { LiveDictation } from '../public/live-dictation.js';
import { Walkthrough } from '../public/walkthrough.js';
import { exposureWarning, focusWarning } from '../public/bike-review.js';

test('final microphone transcript wins over an overlapping video transcript', () => {
  const capturedAt = '2026-10-09T10:00:00Z';
  const audio = {
    capturedAt,
    durationSeconds: 20,
    transcribed: true,
    text: 'No leak',
    requiresReview: true,
  };
  const video = { capturedAt, durationSeconds: 20, transcript: 'Oil leak' };
  const sources = speechSources({ audioClips: [audio], videos: [video] });
  assert.equal(sources.length, 1);
  assert.equal(sources[0].text, 'No leak');
  assert.equal(sources[0].requiresReview, true);
  assert.equal(audioCoversVideo(video, finalAudioSources({ audioClips: [audio] })), true);
});

test('video fallback retains words outside finalized microphone coverage', () => {
  const capturedAt = '2026-10-09T10:00:00Z';
  const audio = { capturedAt, durationSeconds: 10, transcribed: true, text: 'Front tire good' };
  const video = {
    capturedAt,
    durationSeconds: 20,
    transcript: 'Front tire fine. Rear tire cut.',
    segments: [
      { start: 0, end: 8, text: 'Front tire fine.' },
      { start: 12, end: 19, text: 'Rear tire cut.' },
    ],
  };
  assert.deepEqual(
    speechSources({ audioClips: [audio], videos: [video] }).map((x) => x.text),
    ['Front tire good', 'Rear tire cut.'],
  );
  assert.doesNotThrow(() =>
    finalAudioSources({ audioClips: [{ text: 'legacy', transcribed: true }] }),
  );
});

test('uncertainty and protected words need explicit review, with safe highlights', () => {
  const clip = {
    transcribed: true,
    requiresReview: true,
    words: [{ word: '<no>', needsReview: true }],
  };
  assert.equal(clipNeedsReview(clip), true);
  assert.match(highlightedTranscript(clip), /&lt;no&gt;/);
  assert.equal(clipNeedsReview({ ...clip, reviewed: true }), false);
});

test('resampling suppresses out-of-band tones and preserves the final short PCM frame', () => {
  function record(rate, frequency) {
    let Processor;
    const frames = [];
    class Base {
      constructor() {
        this.port = { postMessage: (value) => frames.push(value) };
      }
    }
    runInNewContext(readFileSync(new URL('../public/pcm-worklet.js', import.meta.url), 'utf8'), {
      AudioWorkletProcessor: Base,
      sampleRate: rate,
      Float32Array,
      registerProcessor: (_, p) => {
        Processor = p;
      },
    });
    const node = new Processor();
    for (let at = 0; at < rate; at += 128) {
      node.process([
        [
          Float32Array.from(
            { length: Math.min(128, rate - at) },
            (_, i) => 0.5 * Math.sin((2 * Math.PI * frequency * (at + i)) / rate),
          ),
        ],
      ]);
    }
    node.port.onmessage({ data: 'flush' });
    assert.equal(frames.at(-1).flushed, true);
    const samples = frames.filter((x) => x instanceof Float32Array).flatMap((x) => Array.from(x));
    assert.ok(Math.abs(samples.length - 16000) <= 1);
    return Math.sqrt(
      samples.slice(100).reduce((sum, x) => sum + x * x, 0) / (samples.length - 100),
    );
  }
  for (const rate of [44100, 48000]) {
    assert.ok(record(rate, 1000) > 0.3);
    assert.ok(record(rate, 12000) < 0.01);
  }
});

test('finishing PCM flushes the tail before encoding WAV and ignores late partials', async () => {
  const live = new LiveDictation({});
  live.samples = 4800;
  live.chunks = [new Float32Array(4800)];
  live.node = {
    port: {
      postMessage: () => {
        live.chunks.push(new Float32Array(123));
        live.samples += 123;
        live.finishResolve();
      },
    },
    disconnect() {},
  };
  const bytes = await live.finish();
  assert.equal(bytes.length, 44 + (4800 + 123) * 2);
  assert.equal(live.cancelled, true);
});

test('exposure feedback warns on dark and glaring frames without discarding evidence', () => {
  assert.match(exposureWarning(new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255])), /dark/);
  assert.match(exposureWarning(new Uint8Array([255, 255, 255, 255])), /glare/);
  assert.equal(exposureWarning(new Uint8Array([120, 120, 120, 255])), '');
});

test('focus feedback warns immediately on a detail-free camera frame', () => {
  const flat = new Uint8Array(32 * 32 * 4);
  for (let i = 0; i < flat.length; i += 4) flat.set([120, 120, 120, 255], i);
  assert.match(focusWarning(flat, 32, 32), /blurry|detail/);
  const checker = new Uint8Array(32 * 32 * 4);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const value = (Math.floor(x / 2) + Math.floor(y / 2)) % 2 ? 20 : 230,
        at = (y * 32 + x) * 4;
      checker.set([value, value, value, 255], at);
    }
  assert.equal(focusWarning(checker, 32, 32), '');
});

function reviewFixture({ uncertain = false, unrelated = false, uploaded = true } = {}) {
  const capturedAt = '2026-10-09T10:00:00Z';
  const text = unrelated ? 'This is a laptop.' : 'Front tire has no cuts.';
  const frame = { image: 'test', capturedAt, elapsedSeconds: 0 };
  const session = {
    id: 'test',
    entries: {},
    walkthrough: {
      text,
      batchId: 'first',
      observations: [],
      audioClips: [
        {
          text,
          transcribed: true,
          requiresReview: uncertain,
          policyVersion: 'capture-quality-v1',
          capturedAt,
          durationSeconds: 20,
        },
      ],
      videos: [{ id: 'v', uploaded, capturedAt, durationSeconds: 20 }],
      videoSnapshots: [frame],
    },
  };
  const machine = {
    id: 'motorcycle-demo',
    items: [{ id: 'tire', title: 'Front tire', type: 'visual' }],
  };
  const calls = [],
    elements = new Map();
  const w = Object.create(Walkthrough.prototype);
  Object.assign(w, {
    uploadingVideos: new Set(),
    sync() {},
    renderSnapshots() {},
    renderResults() {},
    el(id) {
      if (!elements.has(id)) elements.set(id, { value: 'en', classList: { toggle() {} } });
      return elements.get(id);
    },
    o: {
      context: () => ({ machine, session }),
      error() {},
      save() {},
      changed() {},
      report() {},
      photoBusy: () => false,
      async api(path) {
        calls.push(path);
        if (path === '/api/interpret-narration')
          return {
            observations: [
              { id: 'o', text, itemId: unrelated ? null : 'tire', outcome: 'observed' },
            ],
          };
        if (path === '/api/review-frames')
          return {
            frames: [
              {
                frameIndex: 0,
                checklistItemId: unrelated ? null : 'tire',
                adequate: !unrelated,
                quality: { usable: true },
                result: 'unable_to_verify',
              },
            ],
          };
        throw new Error('Unexpected request ' + path);
      },
    },
  });
  return { w, session, calls };
}

test('unrelated desk inspection remains unassigned and asks for machine evidence', async () => {
  const { w, session, calls } = reviewFixture({ unrelated: true });
  await w.reviewBike();
  assert.equal(session.walkthrough.reviewSummary.status, 'needs_evidence');
  assert.equal(session.walkthrough.reviewSummary.unmappedStatements, 1);
  assert.equal(Object.keys(session.entries).length, 0);
  assert.ok(!calls.includes('/api/transcribe/video'));
});

test('uncertain final speech waits for approval; rerun reuses image analysis', async () => {
  const { w, session, calls } = reviewFixture({ uncertain: true });
  await w.reviewBike();
  assert.equal(session.walkthrough.reviewSummary.status, 'needs_review');
  assert.equal(session.entries.tire.claim, '');
  session.walkthrough.transcriptApprovedText = session.walkthrough.text;
  await w.reviewBike();
  assert.equal(session.walkthrough.reviewSummary.status, 'complete');
  assert.equal(session.entries.tire.claim, 'Front tire has no cuts.');
  assert.equal(calls.filter((x) => x === '/api/review-frames').length, 1);
  assert.equal(session.entries.tire.confirmed, false);
});

test('available audio and images are analyzed while a video upload is pending', async () => {
  const { w, session, calls } = reviewFixture({ uploaded: false });
  await w.reviewBike();
  assert.equal(session.walkthrough.reviewSummary.status, 'incomplete');
  assert.equal(session.walkthrough.reviewSummary.pendingVideoUploads, 1);
  assert.equal(session.entries.tire.claim, 'Front tire has no cuts.');
  assert.ok(calls.includes('/api/interpret-narration'));
  assert.ok(calls.includes('/api/review-frames'));
  assert.ok(!calls.includes('/api/transcribe/video'));
});
