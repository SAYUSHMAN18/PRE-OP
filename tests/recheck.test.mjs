import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Walkthrough,
  applyObservation,
  cameraStoppedMessage,
  confirmReviewedEntries,
  invalidateContinuousReview,
} from '../public/walkthrough.js';
import {
  appendTranscript,
  clipNeedsReview,
  noteNeedsMapping,
  readyToConfirm,
  combineEvidenceAssessment,
} from '../public/flow.js';
import { renderInspectionReport } from '../public/inspection-report.js';
import { checklistPresentation } from '../public/checklist-presentation.js';

function fixture() {
  const session = {
    id: 'inspection',
    entries: {},
    walkthrough: {
      text: 'Engine oil low.',
      batchId: 'current',
      observations: [],
      audioClips: [],
      videoSnapshots: [],
    },
  };
  const elements = new Map();
  const errors = [];
  const w = Object.create(Walkthrough.prototype);
  Object.assign(w, {
    recording: false,
    working: false,
    routing: false,
    externalLocked: false,
    cameraStarting: false,
    captureToken: 0,
    epoch: 0,
    requestNo: 0,
    o: {
      context: () => ({ session, machine: { id: 'machine', items: [] } }),
      error: (e) => errors.push(e),
      save() {},
      changed() {},
      lock() {},
      photoBusy: () => false,
    },
    el: (id) => {
      if (!elements.has(id))
        elements.set(id, {
          value: '',
          classList: { add() {}, toggle() {} },
          play: async () => {},
        });
      return elements.get(id);
    },
    renderResults() {},
    renderRecordings() {},
    renderSnapshots() {},
  });
  return { w, session, errors };
}
test('Editing mapped text or section requires a fresh mapping', () => {
  const note = {
    text: 'Tire cut.',
    mappedText: 'Tire cut.',
    section: 'Visual',
    mappedSection: 'Visual',
  };
  assert.equal(noteNeedsMapping(note), false);
  note.text += ' Rear wheel.';
  assert.equal(noteNeedsMapping(note), true);
  note.text = note.mappedText;
  note.section = 'Post-Op';
  assert.equal(noteNeedsMapping(note), true);
});
test('Editing a reviewed continuous transcript invalidates the stale report', () => {
  const session = {
    computedReport: { faultScore: 0 },
    walkthrough: { reviewSummary: { status: 'complete' }, textEdited: false },
  };
  invalidateContinuousReview(session);
  assert.equal(session.walkthrough.textEdited, true);
  assert.equal(session.walkthrough.operatorTranscript, true);
  assert.equal(session.walkthrough.reviewSummary, undefined);
  assert.equal(session.computedReport, undefined);
});
test('Stopped camera status reflects actual saved and pending video state', () => {
  assert.equal(
    cameraStoppedMessage({ videos: [], videoSnapshots: [] }, false, true),
    'Camera ready to start.',
  );
  assert.match(
    cameraStoppedMessage({ videos: [{ uploaded: true }] }, false, true),
    /all video segments saved/,
  );
  assert.match(cameraStoppedMessage({ videos: [{ uploaded: false }] }, false, true), /need upload/);
  assert.match(
    cameraStoppedMessage({ videos: [] }, true, true),
    /finishing the last video segment/,
  );
});
test('Checklist presentation uses explicit OK, SR, draft and unknown states', () => {
  const item = { type: 'visual', critical: true };
  assert.deepEqual(checklistPresentation(item, {}), {
    state: 'empty',
    code: '—',
    symbol: '',
    label: 'Not started',
    severity: '',
    safety: true,
    sources: '',
  });
  assert.equal(checklistPresentation(item, { claim: 'Looks clear' }).code, 'DRAFT');
  const okCandidate = checklistPresentation(item, {
    claim: 'Front tire is in perfect condition',
    outcome: 'observed',
    evidenceDisposition: 'ok',
    dictationRefs: ['voice:ok'],
  });
  assert.equal(okCandidate.code, 'OK');
  assert.equal(okCandidate.state, 'ok-candidate');
  assert.match(okCandidate.label, /confirm/i);
  assert.equal(checklistPresentation(item, { confirmed: true, outcome: 'observed' }).code, 'OK');
  assert.equal(checklistPresentation(item, { confirmed: true, outcome: 'unknown' }).code, '?');
  const fault = checklistPresentation(item, {
    confirmed: true,
    reportedIssue: true,
    severity: 'critical',
    dictationRefs: ['voice:1'],
    photos: [{ image: 'x' }],
    result: { result: 'mismatch' },
  });
  assert.equal(fault.code, 'SR');
  assert.equal(fault.severity, 'critical');
  assert.equal(fault.sources, '🎙 📷 ✦');
});
test('One operator action confirms reviewed OK and SR rows while leaving drafts open', () => {
  const machine = {
    items: [{ id: 'tire' }, { id: 'brake' }, { id: 'note' }, { id: 'unclear' }],
  };
  const session = {
    entries: {
      tire: {
        claim: 'Tire is good',
        outcome: 'observed',
        evidenceDisposition: 'ok',
      },
      brake: {
        claim: 'Brake lever is spongy',
        outcome: 'fault',
        evidenceDisposition: 'sr',
        reportedIssue: true,
      },
      note: {
        claim: 'Looked at engine',
        outcome: 'observed',
        evidenceDisposition: 'draft',
      },
      unclear: {
        claim: 'Maybe low',
        outcome: 'unknown',
        evidenceDisposition: 'unknown',
      },
    },
  };
  const result = confirmReviewedEntries(machine, session);
  assert.deepEqual(
    {
      confirmed: result.confirmed,
      ok: result.ok,
      sr: result.sr,
      skipped: result.skipped,
    },
    { confirmed: 2, ok: 1, sr: 1, skipped: 2 },
  );
  assert.equal(session.entries.tire.confirmed, true);
  assert.equal(session.entries.brake.confirmed, true);
  assert.equal(session.entries.note.confirmed, undefined);
  assert.equal(session.entries.unclear.confirmed, undefined);
});
test('Speech and vision combine conservatively into OK, SR or Draft', () => {
  const item = { type: 'visual' };
  assert.equal(
    combineEvidenceAssessment(item, {
      claim: 'Tire looks good',
      photoResults: [{ condition: 'normal', adequate: true }],
    }).status,
    'ok',
  );
  const conflict = combineEvidenceAssessment(item, {
    claim: 'Tire looks good',
    photoResults: [
      {
        condition: 'concern',
        possibleFault: 'Visible crack',
        severitySuggestion: 'major',
      },
    ],
  });
  assert.equal(conflict.status, 'draft');
  assert.equal(conflict.conflict, true);
  assert.equal(
    combineEvidenceAssessment(item, {
      claim: 'Inspected the tire',
      photoResults: [
        {
          condition: 'concern',
          possibleFault: 'Leak',
          severitySuggestion: 'major',
        },
      ],
    }).status,
    'sr',
  );
  assert.equal(
    combineEvidenceAssessment(item, {
      claim: 'Brake failure',
      reportedIssue: true,
      severity: 'critical',
      photoResults: [{ condition: 'normal' }],
    }).severity,
    'critical',
  );
});
test('New note cannot hide edited text or unresolved original audio', () => {
  const { w, session } = fixture(),
    note = session.walkthrough;
  note.observations = [{ applied: true }];
  assert.equal(w.newNote(), false);
  note.mappedText = note.text;
  note.audioClips = [{ transcribed: false }];
  assert.equal(w.newNote(), false);
  note.audioClips[0].reviewed = true;
  assert.equal(w.newNote(), true);
  assert.equal(note.history[0].text, 'Engine oil low.');
});
test('Retry from a prior note retains transcript without filling the current note', () => {
  const { w, session, errors } = fixture(),
    clip = { batchId: 'earlier', transcribed: false };
  w.receiveTranscript({ text: 'Tire is cut.' }, clip, {
    inspectionId: 'inspection',
  });
  assert.equal(session.walkthrough.text, 'Engine oil low.');
  assert.equal(clip.text, 'Tire is cut.');
  assert.equal(clip.transcriptApplied, false);
  assert.equal(clipNeedsReview(clip), true);
  assert.equal(errors.length, 1);
});
test('Long final transcripts are retained in full and cannot silently confirm', () => {
  const entry = { claim: 'x'.repeat(3999) },
    clip = {};
  appendTranscript(entry, clip, { text: 'Engine oil low.' });
  assert.equal(entry.claim.length, 3999);
  assert.equal(clip.text, 'Engine oil low.');
  assert.equal(clip.transcriptApplied, false);
  entry.audioClips = [clip];
  assert.equal(readyToConfirm(entry, { photoRequired: false }), false);
  clip.reviewed = true;
  assert.equal(readyToConfirm(entry, { photoRequired: false }), true);
});
test('A response to an older mapping cannot overwrite a later edit', async () => {
  const { w, session } = fixture();
  let resolve;
  w.o.api = () => new Promise((r) => (resolve = r));
  const pending = w.map(false);
  session.walkthrough.text = 'Coolant normal.';
  ++w.requestNo;
  resolve({
    observations: [{ id: 'old', text: 'Oil low', itemId: 'engine-oil' }],
  });
  await pending;
  assert.deepEqual(session.walkthrough.observations, []);
  assert.equal(noteNeedsMapping(session.walkthrough), true);
});
test('Photo processing never disables stopping an active microphone', () => {
  const { w } = fixture();
  w.recording = true;
  w.setExternalLocked(true);
  assert.equal(w.el('walkRecord').disabled, false);
  assert.equal(w.el('walkMap').disabled, true);
  w.recording = false;
  w.setExternalLocked(true);
  assert.equal(w.el('walkRecord').disabled, true);
});
test('Stopping during camera permission releases a late stream without starting voice', async () => {
  const { w } = fixture();
  let resolve,
    stopped = false,
    voiceStarted = false;
  const oldWindow = globalThis.window,
    oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = { isSecureContext: true };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: { getUserMedia: () => new Promise((r) => (resolve = r)) },
    },
  });
  w.voice = {
    start: async () => {
      voiceStarted = true;
    },
  };
  try {
    const pending = w.startCapture();
    w.stopVideo();
    resolve({
      getTracks: () => [
        {
          stop: () => {
            stopped = true;
          },
        },
      ],
    });
    await pending;
    assert.equal(stopped, true);
    assert.equal(voiceStarted, false);
    assert.equal(w.videoStream, null);
  } finally {
    globalThis.window = oldWindow;
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
    else delete globalThis.navigator;
  }
});
test('Report explains the actual policy instead of hardcoded numbers', () => {
  const html = renderInspectionReport(
    { name: 'Test', items: [] },
    { entries: {} },
    {
      faultScore: 40,
      coverage: 0,
      reviewed: 0,
      required: 1,
      criticalFlags: [],
      sections: [],
      faults: [],
      policy: {
        version: 'custom',
        weights: { highlighted: 7, standard: 2 },
        severity: { minor: 0.1, moderate: 0.4, major: 0.8, critical: 1 },
        criticalFloor: 60,
      },
    },
  );
  assert.match(html, /weight 7/);
  assert.match(html, /minimum of 60/);
  assert.match(html, /0.1 \/ 0.4 \/ 0.8 \/ 1/);
});
test('Report renders the operator readout and incomplete-draft warning', () => {
  const html = renderInspectionReport(
    {
      name: 'Test',
      assetId: 'T-1',
      items: [
        {
          id: 'brake',
          title: 'Brakes',
          section: 'Safety',
          required: true,
          type: 'visual',
          source: {},
        },
      ],
    },
    {
      id: 'session',
      startedAt: '2026-10-13T00:00:00Z',
      checklistVersion: 'v1',
      entries: {
        brake: { claim: 'Looks uncertain', evidenceDisposition: 'draft' },
      },
    },
    {
      summary: 'Draft remains.',
      faultScore: null,
      scoreStatus: 'Provisional',
      scoreMeaning: 'Test',
      coverage: 0,
      reviewed: 0,
      required: 1,
      criticalFlags: [],
      sections: [{ section: 'Safety', total: 1, observed: 1, reviewed: 0 }],
      faults: [],
      pendingStatements: 0,
      statusCounts: {
        confirmedOk: 0,
        serviceRequired: 0,
        draft: 1,
        uninspected: 0,
        severity: { critical: 0, major: 0, moderate: 0, minor: 0 },
      },
      readoutItems: [
        {
          itemId: 'brake',
          section: 'Safety',
          title: 'Brakes',
          status: 'DRAFT',
          reason: 'Looks uncertain',
          safetyHighlighted: true,
        },
      ],
      verbalSummaryText: 'Safety — Brakes — DRAFT: Looks uncertain',
      policy: {
        version: 'custom',
        weights: { highlighted: 3, standard: 1 },
        severity: { minor: 0.25, moderate: 0.5, major: 0.75, critical: 1 },
        criticalFloor: 75,
      },
    },
  );
  assert.match(html, /Read summary aloud/);
  assert.match(html, /Resolve drafts before certification/);
  assert.match(html, /Resolve them before certification/);
  assert.match(html, /Looks uncertain/);
});
test('A later fluid level keeps the previously dictated amount and unit', () => {
  const session = {
    entries: {
      'engine-oil': {
        claim: 'Added two quarts.',
        fluid: { added: 2, unit: 'qt', level: 'low' },
      },
    },
  };
  applyObservation(
    session,
    {
      id: 'new',
      itemId: 'engine-oil',
      text: 'Engine oil normal.',
      fluid: { level: 'normal' },
    },
    'batch',
  );
  assert.deepEqual(session.entries['engine-oil'].fluid, {
    added: 2,
    unit: 'qt',
    level: 'normal',
  });
});
