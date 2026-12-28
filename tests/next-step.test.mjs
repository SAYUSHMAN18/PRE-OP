import test from 'node:test';
import assert from 'node:assert/strict';
import { nextInspectionStep, readyToConfirm, invalidate } from '../public/flow.js';

const visual = { type: 'visual', photoRequired: true };
const photo = { image: 'data:image/png;base64,test' };

test('The phone action guides a recorded visual check through missing evidence and AI review', () => {
  const entry = { claim: '', photos: [], outcome: 'observed' };
  assert.equal(nextInspectionStep(entry, visual, true).kind, 'text');
  entry.claim = 'Right rear tire has a cut.';
  assert.equal(nextInspectionStep(entry, visual, true).kind, 'photo');
  entry.photos.push(photo);
  assert.equal(readyToConfirm(entry, visual), true);
  assert.equal(nextInspectionStep(entry, visual, true).kind, 'ai');
  entry.result = { result: 'mismatch' };
  assert.equal(nextInspectionStep(entry, visual, true).kind, 'save');
  assert.match(nextInspectionStep(entry, visual, true).label, /I reviewed/);
});

test('Manual review and unavailable AI still allow an explicit save; editing reopens review', () => {
  const entry = { claim: 'Tire checked.', photos: [photo], outcome: 'observed' };
  assert.equal(nextInspectionStep(entry, visual, false).kind, 'save');
  entry.aiReviewSkipped = true;
  assert.equal(nextInspectionStep(entry, visual, true).kind, 'save');
  invalidate(entry);
  assert.equal(entry.aiReviewSkipped, false);
  assert.equal(nextInspectionStep(entry, visual, true).kind, 'ai');
});

test('A speech-photo conflict cannot be saved before explicit operator resolution', () => {
  const entry = {
    claim: 'Front tire is in perfect condition.',
    photos: [photo],
    outcome: 'observed',
    evidenceDisposition: 'ok',
    result: {
      result: 'mismatch',
      possibleFault: 'Possible sidewall cut',
      severitySuggestion: 'major',
    },
  };
  assert.equal(nextInspectionStep(entry, visual, true).kind, 'conflict');
  entry.visualConflictResolution = 'ok';
  assert.equal(nextInspectionStep(entry, visual, true).kind, 'save');
});

test('Pending audio, uncertain result and invalid fluid amount point to their own corrections', () => {
  const entry = {
    claim: 'Engine oil low.',
    outcome: 'observed',
    audioClips: [{ transcribed: false }],
  };
  const fluid = { type: 'recorded', photoRequired: false };
  assert.equal(nextInspectionStep(entry, fluid, true).kind, 'audio');
  entry.audioClips[0].reviewed = true;
  entry.outcome = 'unknown';
  assert.equal(nextInspectionStep(entry, fluid, true).kind, 'outcome');
  entry.outcome = 'observed';
  entry.fluid = { added: -2, unit: 'qt' };
  assert.equal(nextInspectionStep(entry, fluid, true).kind, 'fluid');
  entry.fluid.added = 2;
  assert.equal(nextInspectionStep(entry, fluid, true).kind, 'save');
});

test('Saved checks can advance without changing their confirmation; functional checks use manual review', () => {
  assert.equal(nextInspectionStep({ confirmed: true }, visual, true).label, 'Next check');
  assert.equal(
    nextInspectionStep(
      { claim: 'Brakes tested.', outcome: 'observed' },
      { type: 'functional', photoRequired: false },
      true,
    ).kind,
    'save',
  );
});
