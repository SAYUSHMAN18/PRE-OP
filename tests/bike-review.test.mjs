import test from 'node:test';
import assert from 'node:assert/strict';
import { narrationNearFrame, bikeReviewCounts, wordsForStatement } from '../public/bike-review.js';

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
