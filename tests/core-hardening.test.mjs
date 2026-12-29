import test from 'node:test';
import assert from 'node:assert/strict';
import { RevisionSync } from '../public/record-sync.js';
import { combineEvidenceAssessment } from '../public/flow.js';
import { applyObservation, confirmReviewedEntries } from '../public/walkthrough.js';

const defer = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

test('Autosaves coalesce while in flight and carry the last acknowledged revision', async () => {
  const first = defer();
  const sent = [];
  const sync = new RevisionSync(async (snapshot) => {
    sent.push(snapshot);
    if (sent.length === 1) return first.promise;
    return { serverRevision: 2 };
  });
  const a = sync.enqueue({ id: 'one', value: 1, serverRevision: 0 });
  const b = sync.enqueue({ id: 'one', value: 2, serverRevision: 0 });
  const c = sync.enqueue({ id: 'one', value: 3, serverRevision: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sync.pending.size, 1);
  first.resolve({ serverRevision: 1 });
  const results = await Promise.all([a, b, c]);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].value, 3);
  assert.equal(sent[1].serverRevision, 1);
  assert.deepEqual(
    results.map((row) => row.serverRevision),
    [1, 2, 2],
  );
});

test('A revision conflict halts overwrites but does not discard or mutate the phone draft', async () => {
  const original = { id: 'one', value: 'phone evidence', serverRevision: 2 };
  let calls = 0;
  const sync = new RevisionSync(async () => {
    calls++;
    const error = new Error('Conflict');
    error.code = 'revision_conflict';
    throw error;
  });
  await assert.rejects(sync.enqueue(original), /Conflict/);
  await assert.rejects(sync.enqueue(original), /Conflict/);
  assert.equal(calls, 1);
  assert.equal(original.value, 'phone evidence');
  assert.equal(original.serverRevision, 2);
});

test('A transient save failure allows later retry and separates inspection revisions', async () => {
  let calls = 0;
  const sent = [];
  const sync = new RevisionSync(async (snapshot) => {
    sent.push(snapshot);
    if (++calls === 1) throw new Error('Offline');
    return { serverRevision: snapshot.serverRevision + 1 };
  });
  await assert.rejects(sync.enqueue({ id: 'one', serverRevision: 5 }), /Offline/);
  assert.equal((await sync.enqueue({ id: 'one', serverRevision: 5 })).serverRevision, 6);
  assert.equal((await sync.enqueue({ id: 'two', serverRevision: 0 })).serverRevision, 1);
  assert.equal(sent[2].serverRevision, 0);
});

test('Speech plus multiple images always retains the worst valid visual severity', () => {
  const rows = ['minor', 'critical', 'major'].map((severity) => ({
    result: 'mismatch',
    possibleFault: 'Visible damage',
    adequate: true,
    severitySuggestion: severity,
  }));
  for (const photos of [rows, rows.toReversed()]) {
    const assessment = combineEvidenceAssessment(
      { type: 'visual' },
      {
        claim: 'Oil leaking',
        severity: 'minor',
        reportedIssue: true,
        photoResults: photos,
      },
    );
    assert.equal(assessment.status, 'sr');
    assert.equal(assessment.severity, 'critical');
  }
});

test('A derived visual concern cannot be relabeled as a spoken fault to hide conflict', () => {
  const result = combineEvidenceAssessment(
    { type: 'visual' },
    {
      claim: 'Front tire looks good',
      reportedIssue: true,
      outcome: 'fault',
      speechReportedIssue: false,
      evidenceDisposition: 'sr',
      result: { result: 'mismatch', possibleFault: 'Cut' },
    },
  );
  assert.equal(result.conflict, true);
  assert.equal(result.status, 'draft');
});

test('Negated lists and low beam do not create false visual or speech faults', () => {
  for (const claim of [
    'No cuts or punctures',
    'No damage and leaks',
    'No tread separation or exposed tire cords',
    'No sidewall bulges',
    'Headlight low beam working',
  ]) {
    const assessment = combineEvidenceAssessment({ type: 'visual' }, { claim });
    assert.notEqual(assessment.status, 'sr', claim);
  }
  assert.equal(
    combineEvidenceAssessment(
      { type: 'visual' },
      {
        claim: 'Tire good',
        result: { result: 'unable_to_verify', adequate: false, possibleFault: 'Maybe damage' },
      },
    ).status,
    'draft',
  );
});

test('Tread separation is critical and a conflicting photo blocks bulk confirmation', () => {
  const item = { id: 'tires', type: 'visual', photoRequired: true };
  const assessment = combineEvidenceAssessment(item, {
    claim: 'Front tire has tread separation.',
  });
  assert.equal(assessment.status, 'sr');
  assert.equal(assessment.severity, 'critical');
  const entry = {
    claim: 'Right tire has tread separation.',
    evidenceDisposition: 'sr',
    photos: [{ image: 'fixture' }],
    photoResults: [{ condition: 'concern', checklistMatch: 'conflict' }],
  };
  const session = { entries: { tires: entry } };
  assert.equal(confirmReviewedEntries({ items: [item] }, session).skipped, 1);
  entry.visualConflictResolution = 'sr';
  assert.equal(confirmReviewedEntries({ items: [item] }, session).sr, 1);
});

test('Mapped words come from a contiguous statement, not repeated vocabulary elsewhere', () => {
  const source = {
    id: 'audio',
    words: ['Tire', 'good', 'Oil', 'low', 'Tire', 'cracked'].map((word, i) => ({
      word,
      start: i,
      end: i + 1,
      probability: 0.95,
    })),
  };
  const session = { entries: {} };
  applyObservation(
    session,
    {
      id: 'a',
      itemId: 'oil',
      text: 'Oil low',
      disposition: 'sr',
      reportedIssue: true,
      audioSourceId: source.id,
      words: source.words.slice(2, 4),
    },
    'voice',
  );
  assert.deepEqual(
    session.entries.oil.mappedEvidence[0].words.map((word) => word.start),
    [2, 3],
  );
});
