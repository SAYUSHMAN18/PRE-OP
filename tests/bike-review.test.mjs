import test from 'node:test';
import assert from 'node:assert/strict';
import { narrationNearFrame, bikeReviewCounts, wordsForStatement } from '../public/bike-review.js';
import { stageSnapshot } from '../public/inspection-guide.js';
import { faultReplay } from '../public/inspection-report.js';

test('camera still uses speech near its video timestamp', () => {
  const videos = [
    {
      capturedAt: '2026-10-09T10:00:00.000Z',
      durationSeconds: 30,
      segments: [
        { start: 1, end: 3, text: 'Front tire has a cut.' },
        { start: 20, end: 23, text: 'Rear light is on.' },
      ],
    },
  ];
  const front = { capturedAt: '2026-10-09T10:00:02.000Z' };
  const rear = { capturedAt: '2026-10-09T10:00:22.000Z' };
  assert.equal(narrationNearFrame(front, videos), 'Front tire has a cut.');
  assert.equal(narrationNearFrame(rear, videos), 'Rear light is on.');
});

test('review counts distinguish assigned images from unresolved images', () => {
  const counts = bikeReviewCounts([
    { analysis: { checklistItemId: 'bike-front-tire', possibleFault: 'Cut' } },
    { analysis: { checklistItemId: null, possibleFault: '' } },
    {},
  ]);
  assert.deepEqual(counts, { total: 3, reviewed: 2, assigned: 1, concerns: 1 });
});

test('a recovered view of the previous component stays out of assigned evidence', () => {
  const counts = bikeReviewCounts([
    {
      timedForItemId: 'car-exterior-lights',
      analysis: {
        checklistItemId: 'car-front-tires',
        adequate: true,
        possibleFault: 'Split tread',
      },
    },
  ]);
  assert.equal(counts.reviewed, 1);
  assert.equal(counts.assigned, 0);
});

test('frame narration prefers nearby final microphone speech across source boundaries', () => {
  const frame = { capturedAt: '2026-10-09T10:00:10Z' };
  const sources = [
    {
      capturedAt: '2026-10-09T10:00:00Z',
      segments: [
        { start: 3, end: 5, text: 'Left tire is OK.' },
        { start: 8, end: 9, text: 'Rear hose has a leak.' },
      ],
    },
    {
      capturedAt: '2026-10-09T10:00:10Z',
      segments: [{ start: 0, end: 1, text: 'Rear hose has a leak.' }],
    },
  ];
  assert.equal(narrationNearFrame(frame, sources), 'Rear hose has a leak.');
});

test('only a clear snapshot taken during the current stage unlocks advancing', () => {
  const saved = { id: 'matching', guidedStageId: 'cab' };
  const frames = [
    saved,
    { id: 'blurred', guidedStageId: 'cab', captureWarning: 'Move closer' },
    { id: 'other', guidedStageId: 'fluids' },
  ];
  assert.equal(stageSnapshot(frames, 'cab'), saved);
  assert.equal(stageSnapshot(frames, 'exterior'), undefined);
});

test('fault replay links the matching uploaded segment using the spoken word time', () => {
  const session = {
    id: 'inspection',
    walkthrough: {
      videos: [
        { id: 'pending', uploaded: false, capturedAt: '2026-10-09T09:59:00Z', durationSeconds: 5 },
        { id: 'correct', uploaded: true, capturedAt: '2026-10-09T10:00:00Z', durationSeconds: 100 },
      ],
    },
  };
  const quote = {
    audioSourceType: 'microphone',
    audioCapturedAt: '2026-10-09T10:00:15Z',
    words: [{ start: 3 }],
  };
  assert.match(faultReplay(session, quote), /recording=correct#t=17\.00,22\.00$/);
  assert.equal(faultReplay(session, null, { capturedAt: '2026-10-09T09:59:01Z' }), '');
});

test('a mapped sentence retains only its exact transcript words and timestamps', () => {
  const source = {
    id: 'recording-1',
    words: [
      { word: 'Front', start: 0, end: 0.2, probability: 0.98, needsReview: false },
      { word: 'tire', start: 0.21, end: 0.4, probability: 0.97, needsReview: false },
      { word: 'is', start: 0.41, end: 0.5, probability: 0.96, needsReview: false },
      { word: 'perfect', start: 0.51, end: 0.9, probability: 0.94, needsReview: false },
      { word: 'today.', start: 0.91, end: 1.2, probability: 0.9, needsReview: false },
    ],
  };

  assert.deepEqual(wordsForStatement(source, 'Front tire is perfect'), source.words.slice(0, 4));
  assert.deepEqual(wordsForStatement(source, 'Rear tire is perfect'), []);
});
