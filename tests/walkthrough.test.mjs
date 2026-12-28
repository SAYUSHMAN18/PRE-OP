import test from 'node:test';
import assert from 'node:assert/strict';
import { Walkthrough, applyObservation, applyVideoSnapshot } from '../public/walkthrough.js';
import { readyToConfirm } from '../public/flow.js';
import { renderInspectionReport } from '../public/inspection-report.js';
import { videoUrl } from '../public/video-evidence.js';
test('Mapped text fills once and invalidates earlier review without touching another item', () => {
  const session = {
    entries: {
      tires: { claim: 'Earlier observation', confirmed: true, result: { result: 'supports' } },
      'post-tires': { claim: 'Post-op observation' },
    },
  };
  const p = {
    id: 'note1',
    itemId: 'tires',
    text: 'Left tire cut',
    reportedIssue: true,
    outcome: 'fault',
    severity: 'major',
    location: 'left tire',
  };
  assert.equal(applyObservation(session, p, 'batch1'), true);
  assert.equal(applyObservation(session, p, 'batch1'), false);
  const duplicate = { ...p, applied: false };
  assert.equal(applyObservation(session, duplicate, 'batch1'), false);
  assert.equal(session.entries.tires.claim, 'Earlier observation\nLeft tire cut');
  assert.equal(session.entries.tires.confirmed, false);
  assert.equal(session.entries.tires.result, null);
  assert.equal(session.entries['post-tires'].claim, 'Post-op observation');
});
test('Mapped positive sentences retain their source recording and matched words', () => {
  const session = { entries: {} };
  const observation = {
    id: 'positive',
    itemId: 'tires',
    text: 'Front tire is in perfect condition',
    disposition: 'ok',
    outcome: 'observed',
    audioSourceId: 'recording-1',
    audioSourceType: 'microphone',
    audioCapturedAt: '2026-10-12T10:00:00Z',
    words: [{ word: 'Front', start: 0, end: 0.2, probability: 0.98, needsReview: false }],
  };
  assert.equal(applyObservation(session, observation, 'batch'), true);
  assert.equal(session.entries.tires.evidenceDisposition, 'ok');
  assert.equal(session.entries.tires.mappedEvidence[0].audioSourceId, 'recording-1');
  assert.equal(session.entries.tires.mappedEvidence[0].words[0].word, 'Front');
});
test('A new good observation cannot automatically erase a reported fault', () => {
  const s = {
    entries: {
      brakes: {
        claim: 'Brakes failed',
        reportedIssue: true,
        severity: 'critical',
        outcome: 'fault',
      },
    },
  };
  applyObservation(
    s,
    {
      id: 'new',
      itemId: 'brakes',
      text: 'Brakes tested again',
      reportedIssue: false,
      outcome: 'observed',
    },
    'b',
  );
  assert.equal(s.entries.brakes.reportedIssue, true);
  assert.equal(s.entries.brakes.severity, 'critical');
  assert.equal(s.entries.brakes.outcome, 'fault');
});
test('Unassigned and dismissed statements never fill a field', () => {
  const s = { entries: {} };
  assert.equal(applyObservation(s, { id: 'a', text: 'unknown' }, 'b'), false);
  assert.equal(
    applyObservation(s, { id: 'a', text: 'ignored', itemId: 'tires', dismissed: true }, 'b'),
    false,
  );
  assert.deepEqual(s.entries, {});
});
test('Observation overflow remains pending rather than truncating evidence', () => {
  const s = { entries: { tires: { claim: 'x'.repeat(3999) } } },
    p = { id: 'a', itemId: 'tires', text: 'additional evidence' };
  assert.equal(applyObservation(s, p, 'b'), false);
  assert.equal(s.entries.tires.claim.length, 3999);
  assert.ok(p.applyError);
  assert.ok(!p.applied);
});
test('Video timeline frames attach to a reviewed checklist item and invalidate stale results', () => {
  const frame = {
    image: 'data:image/jpeg;base64,frame',
    capturedAt: '2026-10-08T05:00:00Z',
    elapsedSeconds: 20,
  };
  const session = {
    entries: {
      tires: { claim: 'Cut visible', photos: [], confirmed: true, result: { result: 'supports' } },
    },
  };
  assert.equal(applyVideoSnapshot(session, frame, 'tires'), true);
  assert.equal(session.entries.tires.photos[0].image, frame.image);
  assert.equal(session.entries.tires.photos[0].videoElapsedSeconds, 20);
  assert.equal(session.entries.tires.confirmed, false);
  assert.equal(session.entries.tires.result, null);
  assert.equal(frame.appliedItemId, 'tires');
  assert.equal(applyVideoSnapshot(session, frame, 'tires'), false);
});
test('Video frames can be attached after four existing photos', () => {
  const session = {
    entries: {
      tires: {
        claim: 'Tire inspection',
        photos: Array.from({ length: 4 }, () => ({ image: 'existing' })),
      },
    },
  };
  const frame = { image: 'data:image/jpeg;base64,frame' };
  assert.equal(applyVideoSnapshot(session, frame, 'tires'), true);
  assert.equal(session.entries.tires.photos.length, 5);
  assert.equal(frame.appliedItemId, 'tires');
});
test('A recording frame does not inherit a stale checklist item from the previous mapped note', async () => {
  const oldDocument = globalThis.document,
    video = { videoWidth: 640, videoHeight: 480 },
    status = {},
    session = {
      walkthrough: {
        text: 'Partial statement for a different component.',
        observations: [{ itemId: 'tires', text: 'Previous tire check.' }],
        videoSnapshots: [],
        videos: [],
      },
    },
    canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage() {} }),
      toDataURL: () => 'data:image/jpeg;base64,frame',
    };
  globalThis.document = { createElement: () => canvas };
  try {
    const walk = Object.create(Walkthrough.prototype);
    walk.o = { context: () => ({ session }), save() {}, error() {} };
    walk.el = (id) => (id === 'walkVideo' ? video : status);
    walk.videoStream = {};
    walk.snapshotBusy = false;
    walk.videoStartedAt = Date.now();
    walk.renderSnapshots = () => {};
    walk.isBike = () => false;
    await walk.captureSnapshot();
    const [frame] = session.walkthrough.videoSnapshots;
    assert.equal(frame.suggestedItemId, null);
    assert.equal(frame.selectedItemId, '');
    assert.equal(frame.suggestedStatement, '');
  } finally {
    globalThis.document = oldDocument;
  }
});
test('Not checked cannot be confirmed even with a photo', () => {
  assert.equal(
    readyToConfirm(
      { claim: 'Not checked', outcome: 'unknown', photos: [{ image: 'x' }] },
      { photoRequired: true },
    ),
    false,
  );
});
test('Report escapes operator text and displays unknown score with incomplete coverage', () => {
  const html = renderInspectionReport(
    { name: 'Machine', assetId: '1', items: [] },
    {
      id: 'id',
      entries: {},
      walkthrough: {
        videoSnapshots: [
          {
            image: 'data:image/jpeg;base64,frame',
            elapsedSeconds: 20,
            capturedAt: '2026-10-08T05:00:00Z',
            transcript: 'Engine oil is low.',
          },
        ],
      },
    },
    {
      faultScore: null,
      coverage: 0,
      reviewed: 0,
      required: 1,
      scoreStatus: 'Provisional',
      summary: '<img onerror=bad>',
      criticalFlags: [],
      scoreMeaning: 'Unknown',
      policy: { version: 'test' },
      sections: [],
      faults: [],
    },
  );
  assert.ok(html.includes('&lt;img onerror=bad&gt;'));
  assert.ok(html.includes('—'));
  assert.ok(!html.includes('<img onerror=bad>'));
  assert.ok(html.includes('Camera evidence timeline · 1 frame'));
  assert.ok(html.includes('Engine oil is low.'));
});

test('Report links each mapped sentence, recognized words, and visual result to its evidence', () => {
  const audioId = 'audio-recording-1';
  const frameId = 'frame-1';
  const html = renderInspectionReport(
    {
      name: 'Machine',
      assetId: '1',
      items: [
        {
          id: 'tire',
          title: 'Front tire',
          section: 'Tires',
          type: 'visual',
          required: true,
          source: { document: 'Checklist' },
        },
      ],
    },
    {
      id: 'inspection-1',
      checklistVersion: 'v1',
      startedAt: '2026-10-12T10:00:00Z',
      entries: {
        tire: {
          claim: 'Front tire is good.',
          evidenceDisposition: 'ok',
          mappedEvidence: [
            {
              text: 'Front tire is good.',
              disposition: 'ok',
              audioSourceId: audioId,
              audioSourceType: 'microphone',
              words: [{ word: 'Front', start: 0, end: 0.2 }],
            },
          ],
          photos: [{ image: 'data:image/jpeg;base64,frame', frameId }],
          photoResults: [
            {
              condition: 'normal',
              componentName: 'tire',
              visualObservation: 'No visible concern.',
              frameId,
              elapsedSeconds: 10,
            },
          ],
        },
      },
      walkthrough: {
        audioClips: [
          { id: audioId, createdAt: '2026-10-12T10:00:00Z', text: 'Front tire is good.' },
        ],
      },
    },
    {
      faultScore: null,
      coverage: 0,
      reviewed: 0,
      required: 1,
      scoreStatus: 'Provisional',
      summary: '1 OK awaiting confirmation',
      criticalFlags: [],
      scoreMeaning: 'Unknown',
      policy: { version: 'test' },
      sections: [],
      faults: [],
      complete: false,
      observed: 1,
      pendingStatements: 0,
      statusCounts: {
        confirmedOk: 0,
        okCandidates: 1,
        serviceRequired: 0,
        draft: 0,
        unknown: 0,
        recorded: 0,
        uninspected: 0,
      },
      readoutText: 'Tires. Front tire. Draft. Speech and visual evidence conflict.',
      readoutItems: [
        {
          itemId: 'tire',
          section: 'Tires',
          title: 'Front tire',
          status: 'draft',
          severity: 'major',
          reason: 'Speech says good; visual review found a possible cut.',
          safety: false,
          conflict: true,
        },
      ],
    },
  );

  assert.ok(html.includes('OK awaiting confirmation'));
  assert.ok(html.includes('Read summary aloud'));
  assert.ok(html.includes('id="readoutExceptionsOnly"'));
  assert.ok(html.includes('id="readoutShowAll"'));
  assert.match(html, /data-readout-status="draft"/);
  assert.ok(html.includes('Speech and visual evidence conflict'));
  assert.ok(html.includes('Speech and visual evidence conflict. This item remains a draft'));
  assert.ok(html.includes('Review / correct field'));
  assert.ok(html.includes(`href="#audio-source-${audioId}"`));
  assert.ok(html.includes('Matched words: Front (0–0.2s)'));
  assert.ok(html.includes(`href="#photo-frame-${frameId}"`));
  assert.ok(html.includes(`id="photo-frame-${frameId}"`));
});

test('Full bike video is linked separately from JSON inspection evidence', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const recording = '00000000-0000-4000-8000-000000000002';
  assert.equal(videoUrl(id, recording), `/api/video?inspection=${id}&recording=${recording}`);
  const html = renderInspectionReport(
    { name: 'Bike', assetId: 'BIKE', items: [] },
    {
      id,
      entries: {},
      walkthrough: {
        videos: [
          {
            id: recording,
            durationSeconds: 28,
            capturedAt: '2026-10-09T08:00:00Z',
            uploaded: true,
          },
        ],
      },
    },
    {
      faultScore: null,
      coverage: 0,
      reviewed: 0,
      required: 1,
      scoreStatus: 'Provisional',
      summary: 'Unknown',
      criticalFlags: [],
      scoreMeaning: 'Unknown',
      policy: { version: 'test' },
      sections: [],
      faults: [],
    },
  );
  assert.ok(html.includes(`src="${videoUrl(id, recording)}"`));
  assert.ok(html.includes('Saved on server'));
});
