import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  machineFromQR,
  photosFor,
  readyToConfirm,
  invalidate,
  appendTranscript,
  editTranscript,
  combineChecks,
  imageSha256,
  reviewResumeIndex,
  attachTimedFrame,
  combineEvidenceAssessment,
} from '../public/flow.js';
import { checklistPresentation } from '../public/checklist-presentation.js';
import { Camera } from '../public/camera.js';
import { VoiceCapture } from '../public/voice.js';
import { LiveDictation, encodeWav, shouldFlushUtterance } from '../public/live-dictation.js';
function vendor(name) {
  const context = { module: { exports: {} } };
  context.exports = context.module.exports;
  runInNewContext(readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8'), context);
  return context.module.exports;
}
test('Invalid fluid quantities cannot be confirmed', () => {
  const item = { photoRequired: false };
  for (const added of [-1, 10001, NaN, Infinity, '1'])
    assert.equal(readyToConfirm({ claim: 'Test reading', fluid: { added } }, item), false);
  for (const added of [null, 0, 1.5, 10000])
    assert.equal(readyToConfirm({ claim: 'Test reading', fluid: { added } }, item), true);
});
const qrcode = vendor('qrcode.js'),
  jsQR = vendor('jsQR.js');
const machines = [
    { id: 'cat-966m', assetId: '100-019370' },
    { id: 'komatsu-wa500', assetId: '100-013702' },
    { id: 'motorcycle-demo', assetId: 'BIKE-PILOT' },
  ],
  origin = 'http://127.0.0.1:3000';
test('Native camera QR links, old query links and asset numbers resolve the right machine', () => {
  assert.equal(machineFromQR(`${origin}/inspect/cat-966m`, machines, origin), 'cat-966m');
  assert.equal(
    machineFromQR(`${origin}/?machine=komatsu-wa500`, machines, origin),
    'komatsu-wa500',
  );
  assert.equal(machineFromQR('100-013702', machines, origin), 'komatsu-wa500');
  assert.equal(
    machineFromQR(`${origin}/inspect/motorcycle-demo`, machines, origin),
    'motorcycle-demo',
  );
});
test('Unknown machines and QR links to other sites never silently open a default machine', () => {
  for (const text of [
    'wrong-machine',
    `${origin}/inspect/no-such-machine`,
    'https://unrelated.example/inspect/cat-966m',
    'javascript:alert(1)',
  ])
    assert.throws(() => machineFromQR(text, machines, origin));
});
test('Generated QR pixels really decode to the direct phone link', () => {
  const text = `${origin}/inspect/komatsu-wa500`,
    qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const margin = 4,
    scale = 6,
    width = (qr.getModuleCount() + margin * 2) * scale,
    pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < qr.getModuleCount(); y++)
    for (let x = 0; x < qr.getModuleCount(); x++)
      if (qr.isDark(y, x))
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++) {
            const offset =
              ((y + margin) * scale + dy) * width * 4 + ((x + margin) * scale + dx) * 4;
            pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 0;
          }
  assert.equal(jsQR(pixels, width, width).data, text);
});
test('Old single-photo drafts remain usable; new evidence requires reviewed text and a photo', () => {
  const entry = { claim: 'Tire has a cut.', image: 'old-photo' };
  assert.equal(photosFor(entry).length, 1);
  assert.ok(readyToConfirm(entry));
  assert.equal(readyToConfirm({ claim: '', photos: [{ image: 'photo' }] }), false);
});
test('Photo-review retry resumes only for the same statement, row and exact photo bytes', async () => {
  const hash = await imageSha256('data:image/jpeg;base64,YWJj');
  assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const first = { result: 'supports', checklistItemId: 'tires', imageSha256: hash };
  const entry = {
    claim: 'Left tire has a visible cut.',
    aiReviewClaim: 'Left tire has a visible cut.',
    photoResults: [first],
  };
  assert.equal(reviewResumeIndex(entry, [hash, 'next-photo'], 'tires'), 1);
  assert.equal(reviewResumeIndex(entry, ['changed-photo'], 'tires'), 0);
  assert.equal(reviewResumeIndex(entry, [hash], 'brakes'), 0);
  entry.claim = 'Left tire looks normal.';
  assert.equal(reviewResumeIndex(entry, [hash], 'tires'), 0);
  invalidate(entry);
  assert.equal(entry.photoResults, null);
  assert.equal(entry.aiReviewClaim, null);
});
test('A timestamped camera frame is saved against its current checklist line', () => {
  const session = {
    entries: {
      tires: {
        claim: 'Cut on left tire',
        photos: [],
        confirmed: true,
        result: { result: 'supports' },
      },
    },
  };
  const frame = {
    image: 'data:image/jpeg;base64,frame',
    capturedAt: '2026-10-08T05:00:00Z',
    elapsedSeconds: 10,
    transcript: 'Cut on left tire',
  };
  assert.equal(attachTimedFrame(session, 'tires', frame), true);
  assert.equal(session.entries.tires.photos[0].videoElapsedSeconds, 10);
  assert.equal(session.entries.tires.confirmed, false);
  assert.equal(session.entries.tires.result, null);
  assert.equal(session.walkthrough.videoSnapshots[0].appliedItemId, 'tires');
});
test('Line-item camera frames continue past prior per-item and inspection caps', () => {
  const frame = {
    image: 'data:image/jpeg;base64,frame',
    capturedAt: '2026-10-08T05:00:00Z',
    elapsedSeconds: 10,
  };
  const itemLimit = {
    entries: { tires: { photos: Array.from({ length: 4 }, () => ({ image: 'saved' })) } },
  };
  assert.equal(attachTimedFrame(itemLimit, 'tires', frame), true);
  assert.equal(itemLimit.entries.tires.photos.length, 5);
  const inspectionLimit = {
    entries: {},
    walkthrough: { videoSnapshots: Array.from({ length: 60 }, () => ({ image: 'saved' })) },
  };
  assert.equal(attachTimedFrame(inspectionLimit, 'tires', frame), true);
  assert.equal(inspectionLimit.walkthrough.videoSnapshots.length, 61);
});
test('Transcript retry is idempotent and edits invalidate previous AI confirmation', () => {
  const entry = {
      claim: 'Left front.',
      confirmed: true,
      result: { result: 'supports' },
      photoResults: [{}],
    },
    clip = { transcribed: false };
  appendTranscript(entry, clip, { text: 'Tire has a cut.' });
  appendTranscript(entry, clip, { text: 'Tire has a cut.' });
  assert.equal(entry.claim, 'Left front. Tire has a cut.');
  assert.equal(entry.confirmed, false);
  assert.equal(entry.result, null);
  assert.equal(entry.photoResults, null);
  entry.confirmed = true;
  invalidate(entry);
  assert.equal(entry.confirmed, false);
});
test('A good second view never conceals a mismatch or unverifiable first view', () => {
  const good = { result: 'supports', explanation: 'Intact.' },
    bad = { result: 'mismatch', explanation: 'Visible cut.', possibleFault: 'Cut.' },
    uncertain = { result: 'unable_to_verify', explanation: 'Too dark.' };
  assert.equal(combineChecks([good, bad]).result, 'mismatch');
  assert.equal(combineChecks([uncertain, good]).result, 'unable_to_verify');
  assert.match(combineChecks([bad, good]).possibleFault, /Cut/);
});
test('Checklist alignment is aggregated conservatively across attached photos', () => {
  assert.equal(
    combineChecks([
      { result: 'supports', checklistMatch: 'consistent' },
      { result: 'supports', checklistMatch: 'partial' },
    ]).checklistMatch,
    'partial',
  );
  assert.equal(
    combineChecks([
      { result: 'supports', checklistMatch: 'consistent' },
      { result: 'unable_to_verify', checklistMatch: 'conflict' },
    ]).checklistMatch,
    'conflict',
  );
});
test('Closing the photo camera releases only its video stream, leaving the independent voice recorder alive', () => {
  let videoStopped = false,
    micStopped = false;
  const dialog = {
    open: true,
    close() {
      this.open = false;
    },
    addEventListener() {},
  };
  const camera = new Camera({ dialog, video: {}, status: {}, snap: {}, close: {} });
  camera.stream = {
    getTracks: () => [
      {
        stop: () => {
          videoStopped = true;
        },
      },
    ],
  };
  const voice = new VoiceCapture({});
  voice.recording = true;
  voice.stream = {
    getTracks: () => [
      {
        stop: () => {
          micStopped = true;
        },
      },
    ],
  };
  camera.stop();
  assert.ok(videoStopped);
  assert.equal(micStopped, false);
  assert.ok(voice.recording);
});
test('Closing the camera while permission is pending disposes a late stream', async () => {
  let resolve,
    stopped = false;
  const oldWindow = globalThis.window,
    oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = { isSecureContext: true };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => new Promise((r) => (resolve = r)) } },
  });
  const dialog = {
    open: false,
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    addEventListener() {},
  };
  try {
    const camera = new Camera({ dialog, video: {}, status: {}, snap: {}, close: {} });
    const opening = camera.open('photo');
    camera.stop();
    resolve({
      getTracks: () => [
        {
          stop: () => {
            stopped = true;
          },
        },
      ],
    });
    await opening;
    assert.ok(stopped);
    assert.equal(camera.stream, null);
  } finally {
    globalThis.window = oldWindow;
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
    else delete globalThis.navigator;
  }
});

test('Closing the camera while a photo is encoding prevents a late attachment', async () => {
  let finishEncoding,
    attached = false;
  const oldWindow = globalThis.window,
    oldDocument = globalThis.document;
  globalThis.window = { isSecureContext: true };
  globalThis.document = {
    createElement() {
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {} }),
        toBlob(resolve) {
          finishEncoding = resolve;
        },
      };
    },
  };
  const dialog = {
    open: true,
    close() {
      this.open = false;
    },
    addEventListener() {},
  };
  try {
    const camera = new Camera({
      dialog,
      video: { videoWidth: 640, videoHeight: 480 },
      status: {},
      snap: {},
      close: {},
      onPhoto: async () => {
        attached = true;
      },
    });
    const capture = camera.capture();
    camera.stop();
    finishEncoding(new Blob(['photo'], { type: 'image/jpeg' }));
    await capture;
    assert.equal(attached, false);
    assert.equal(camera.stream, null);
  } finally {
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
  }
});

test('Optional functional photos do not block saving; visual evidence still needs a photo', () => {
  assert.equal(readyToConfirm({ claim: 'Unit is off.' }, { photoRequired: false }), true);
  assert.equal(readyToConfirm({ claim: 'Wheel looks intact.' }, { photoRequired: true }), false);
});
test('Combined evidence shows conflicts as drafts and never lets a photo clear speech faults', () => {
  const item = { id: 'tires', title: 'Tires', type: 'visual' };
  const concern = {
    possibleFault: 'Possible sidewall cut',
    severitySuggestion: 'major',
    result: 'mismatch',
  };
  const conflict = {
    claim: 'The tire is in perfect condition.',
    evidenceDisposition: 'ok',
    photoResults: [concern],
  };
  assert.deepEqual(combineEvidenceAssessment(item, conflict), {
    status: 'draft',
    conflict: true,
    severity: 'major',
    reason: 'Speech and visual evidence disagree. Review both before deciding.',
  });
  assert.equal(checklistPresentation(item, conflict).state, 'draft');
  assert.equal(
    combineEvidenceAssessment(item, {
      claim: 'The sidewall has a cut.',
      photoResults: [{ condition: 'normal', visualObservation: 'No clear defect.' }],
    }).status,
    'sr',
  );
  assert.equal(
    combineEvidenceAssessment(item, {
      claim: 'The tire is in perfect condition.',
      photoResults: [{ result: 'supports', checklistMatch: 'consistent' }],
    }).status,
    'ok',
  );
  assert.equal(
    combineEvidenceAssessment(item, {
      claim: 'Tires not checked.',
      photoResults: [{ result: 'supports' }],
    }).status,
    'unknown',
  );
  assert.equal(
    combineEvidenceAssessment(item, { claim: "The tire doesn't look normal." }).status,
    'sr',
  );
});
test('Final dictation replaces the partial words without duplicating earlier observations', () => {
  const entry = { claim: 'Earlier observation. Tire has cut' },
    clip = { baseClaim: 'Earlier observation.', previewClaim: 'Earlier observation. Tire has cut' };
  appendTranscript(entry, clip, { text: 'The tire has a cut.' });
  assert.equal(entry.claim, 'Earlier observation. The tire has a cut.');
  assert.equal(clip.transcriptApplied, true);
});
test('A retry preserves the operator correction made after a failed final transcript', () => {
  const entry = { claim: 'Corrected: right rear tire.' },
    clip = { baseClaim: '', previewClaim: 'Left rear tire' };
  appendTranscript(entry, clip, { text: 'The left rear tire.' });
  assert.equal(entry.claim, 'Corrected: right rear tire.');
  assert.equal(clip.transcriptApplied, false);
});
test('Editing a prior applied transcript updates its observation and invalidates review', () => {
  const entry = {
      claim: 'Left front tire has a cut.',
      confirmed: true,
      result: { result: 'supports' },
    },
    clip = { text: 'has a cut', transcribed: true, transcriptApplied: true };
  const result = editTranscript(entry, clip, 'has a deep cut');
  assert.deepEqual(result, { changed: true, applied: true });
  assert.equal(entry.claim, 'Left front tire has a deep cut.');
  assert.equal(clip.text, 'has a deep cut');
  assert.equal(entry.confirmed, false);
  assert.equal(entry.result, null);
});
test('Editing a transcript with ambiguous observation text preserves it for manual review', () => {
  const entry = { claim: 'Oil low. Oil low.', confirmed: true },
    clip = { text: 'Oil low.', transcribed: true, transcriptApplied: true };
  const result = editTranscript(entry, clip, 'Oil level is low.');
  assert.deepEqual(result, { changed: true, applied: false });
  assert.equal(entry.claim, 'Oil low. Oil low.');
  assert.equal(clip.transcriptApplied, false);
  assert.equal(clip.reviewed, false);
  assert.match(clip.reviewReason, /manually/);
});
test('Transcript edits cannot silently clear a recording transcript', () => {
  const clip = { text: 'Original transcript', transcribed: true };
  assert.throws(() => editTranscript({ claim: '' }, clip, '  '), /cannot be blank/);
  assert.equal(clip.text, 'Original transcript');
});
test('PCM snapshots are complete 16 kHz WAV files with clipped signed samples', () => {
  const bytes = encodeWav([new Float32Array([0, 1, -1, 2, -2])]);
  const view = new DataView(bytes.buffer);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'RIFF');
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(40, true), 10);
  assert.equal(view.getInt16(46, true), 32767);
  assert.equal(view.getInt16(48, true), -32768);
  assert.equal(view.getInt16(50, true), 32767);
});
test('Live dictation previews wait for a 500 ms pause and bound continuous-speech delay', () => {
  const base = {
    lastFlushAt: 1000,
    lastSpeechAt: 4000,
    lastFlushedSpeechAt: 0,
  };
  assert.equal(shouldFlushUtterance({ ...base, now: 4499 }), false);
  assert.equal(shouldFlushUtterance({ ...base, now: 4500 }), true);
  assert.equal(shouldFlushUtterance({ ...base, now: 8999, lastFlushedSpeechAt: 4000 }), false);
  assert.equal(shouldFlushUtterance({ ...base, now: 9000, lastFlushedSpeechAt: 0 }), true);
  assert.equal(shouldFlushUtterance({ ...base, now: 9000, lastSpeechAt: 0 }), false);
});
test('Successful final transcription releases bulky PCM while retaining its evidence hash', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ text: 'Front tire looks good.', audioSha256: 'a'.repeat(64) }),
  });
  try {
    const clip = { audio: 'data:audio/webm;base64,eA==', pcmAudio: 'data:audio/wav;base64,eA==' };
    const voice = new VoiceCapture({
      onBusy() {},
      onStatus() {},
      onError(message) {
        throw new Error(message);
      },
      async onTranscript(result, target) {
        Object.assign(target, result, { transcribed: true });
      },
      onEvidenceUpdated() {},
    });
    voice.binding = { machineId: 'motorcycle-demo', itemId: 'bike-front-tire', language: 'en' };
    await voice.transcribe(clip);
    assert.equal(clip.pcmAudio, undefined);
    assert.equal(clip.audio, 'data:audio/webm;base64,eA==');
    assert.equal(clip.transcriptionAudioSha256, 'a'.repeat(64));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('Live snapshots update text before Stop, never queue duplicate requests, and ignore stale replies', async () => {
  const originalFetch = globalThis.fetch;
  let complete,
    calls = 0;
  const seen = [];
  globalThis.fetch = async () => {
    calls++;
    return new Promise((resolve) => {
      complete = () =>
        resolve({
          ok: true,
          status: 200,
          json: async () => ({ text: 'Left front tire.', sequence: 1 }),
        });
    });
  };
  try {
    const live = new LiveDictation({ onPartial: (r) => seen.push(r.text) });
    live.binding = { machineId: 'cat-966m', itemId: 'tires' };
    live.samples = 16000;
    live.chunks = [new Float32Array(16000).fill(0.01)];
    const first = live.flush();
    await live.flush();
    assert.equal(calls, 1);
    complete();
    await first;
    assert.deepEqual(seen, ['Left front tire.']);
    assert.equal(live.cancelled, false);
    live.samples += 16000;
    live.chunks.push(new Float32Array(16000));
    const second = live.flush();
    live.stop();
    complete();
    await second;
    assert.equal(seen.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('Audio worklet converts 48 kHz input to continuous 16 kHz frames without microphone ownership', () => {
  let Processor;
  const frames = [];
  class Base {
    constructor() {
      this.port = { postMessage: (frame) => frames.push(frame) };
    }
  }
  const context = {
    AudioWorkletProcessor: Base,
    sampleRate: 48000,
    Float32Array,
    registerProcessor: (_, p) => {
      Processor = p;
    },
  };
  runInNewContext(
    readFileSync(new URL('../public/pcm-worklet.js', import.meta.url), 'utf8'),
    context,
  );
  const node = new Processor();
  for (let i = 0; i < 375; i++) node.process([[new Float32Array(128).fill(0.2)]]);
  assert.equal(
    frames.reduce((n, f) => n + f.length, 0),
    16000,
  );
  // FIR starts with zero history; its steady-state gain must preserve speech level.
  assert.ok(Math.abs(frames[0][100] - 0.2) < 0.00001);
});
