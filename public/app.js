import { Walkthrough } from '/walkthrough.js';
import { renderInspectionReport } from '/inspection-report.js';
import { checklistPresentation } from '/checklist-presentation.js';
import { RevisionSync } from '/record-sync.js';
import { VoiceCapture } from '/voice.js';
import { Camera } from '/camera.js';
import { highlightedTranscript, captureDiagnostics } from '/bike-review.js';
import { removeInspectionVideos } from '/video-evidence.js';
import { FLEET_PROFILES, machineProfile } from '/fleet-profile.js';
import {
  machineFromQR,
  photosFor,
  readyToConfirm,
  invalidate,
  appendTranscript,
  editTranscript,
  combineChecks,
  combineEvidenceAssessment,
  imageSha256,
  reviewResumeIndex,
  attachTimedFrame,
  nextInspectionStep,
  clipNeedsReview,
} from '/flow.js';
const $ = (id) => document.getElementById(id);
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const labels = {
  supports: 'No visible conflict found — not proof',
  mismatch: 'Visible evidence may conflict — review needed',
  unable_to_verify: 'Cannot determine from this image',
};
const matchLabels = {
  consistent: 'Statement and photo align with this checklist row',
  partial: 'Only part of this checklist row is supported',
  conflict: 'Statement, photo or component may not match this row',
  unclear: 'Checklist match is unclear',
};
let config, machine, session, db, voice, camera, previousDraft, walk;
let walkBusy = false,
  captureItemId = null;
let busy = false,
  resetting = false,
  voiceBusy = false,
  listening = false,
  photoBusy = false,
  lineCameraStarting = false,
  lineCameraStream = null,
  lineCameraTimer = null,
  lineCameraStartedAt = 0,
  saveTimer,
  promptAudio,
  recordTimer,
  recordStarted;
let summarySpeechToken = 0;
let localQueue = Promise.resolve(),
  serverQueue = Promise.resolve();
const recordSync = new RevisionSync((snapshot) => api('/api/session', snapshot));
let lastSyncError = null;
let saveEpoch = 0;
const portalOrigin = () => config?.publicOrigin || location.origin;
const item = () => machine.items[session.activeIndex];
const entry = () =>
  (session.entries[item().id] ||= {
    claim: '',
    image: '',
    photos: [],
    reportedIssue: false,
    result: null,
    confirmed: false,
  });
function applyEvidenceDecision(target, definition) {
  const decision = combineEvidenceAssessment(definition, target);
  target.evidenceDisposition = decision.status;
  target.evidenceConflict = decision.conflict;
  target.evidenceDecisionReason = decision.reason;
  target.reportedIssue = decision.status === 'sr';
  target.outcome =
    decision.status === 'sr' ? 'fault' : decision.status === 'unknown' ? 'unknown' : 'observed';
  if (decision.severity) target.severity = decision.severity;
  else if (!target.reportedIssue) delete target.severity;
  return decision;
}
const locked = () => busy || voiceBusy || listening || photoBusy || walkBusy || lineCameraStarting;
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function blankSession(id) {
  const plan = config.machines.find((machine) => machine.id === id)?.guidedPlan;
  return {
    id: uuid(),
    machineId: id,
    resetVersion: config.resetVersions?.[id] || 0,
    startedAt: new Date().toISOString(),
    activeIndex: 0,
    entries: {},
    checklistVersion: config.checklistVersion,
    autoRead: false,
    ...(plan ? { guided: { version: plan.version, stageId: 'identity', checkpoints: {} } } : {}),
  };
}
function applyMachineIdentity() {
  const profile = machineProfile(machine),
    fleet = Boolean(FLEET_PROFILES[machine.id]);
  document.body.dataset.machineTheme = profile.theme;
  $('inspection').dataset.inspectionProfile = machine.inspectionProfile || profile.id;
  document.querySelector('meta[name="theme-color"]').content =
    profile.theme === 'cat' ? '#16191c' : profile.theme === 'komatsu' ? '#003b70' : '#1f2a33';
  $('machineMark').textContent = profile.mark;
  document.title = `${machine.name} | Preop Inspector`;
  $('walkthroughSummary').textContent = fleet
    ? `Continuous ${profile.model} voice + camera inspection`
    : 'Continuous voice + camera inspection';
}
function showError(message) {
  $('error').textContent = message;
  $('error').classList.toggle('hidden', !message);
}
async function api(path, body) {
  const timeout = ['/api/transcribe', '/api/transcribe/video'].includes(path)
    ? 180000
    : ['/api/verify', '/api/review-frames', '/api/interpret-narration'].includes(path)
      ? 110000
      : 20000;
  const signal = AbortSignal.timeout(timeout);
  const retryable = [
    '/api/verify',
    '/api/review-frames',
    '/api/interpret-narration',
    '/api/transcribe',
    '/api/transcribe/video',
  ].includes(path);
  const options =
    body === undefined
      ? { signal }
      : {
          signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        };
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(path, options);
    const data = await response.json();
    if (!response.ok) {
      if (retryable && [429, 503].includes(response.status) && attempt < 2 && !signal.aborted) {
        const seconds = Math.min(
          30,
          Math.max(1, Number(data.retryAfterSeconds || response.headers.get('Retry-After')) || 2),
        );
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
        continue;
      }
      const error = new Error(data.error || 'Could not complete the request.');
      error.status = response.status;
      error.code = data.code;
      error.retryAfterSeconds = data.retryAfterSeconds;
      throw error;
    }
    return data;
  }
}
// Keep the existing draft database version: another open tab must not block startup.
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('preop-inspector-v1');
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('sessions'))
        request.result.createObjectStore('sessions', { keyPath: 'machineId' });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}
function openArchiveDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('preop-inspector-archives-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('archives', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function archiveDraft(draft) {
  const archiveDb = await openArchiveDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = archiveDb.transaction('archives', 'readwrite');
      tx.objectStore('archives').put(draft);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    archiveDb.close();
  }
}
async function getArchived(id) {
  const archiveDb = await openArchiveDatabase();
  try {
    const record = await new Promise((resolve, reject) => {
      const request = archiveDb.transaction('archives').objectStore('archives').get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (record || !db.objectStoreNames.contains('archives')) return record;
    return await new Promise((resolve, reject) => {
      const request = db.transaction('archives').objectStore('archives').get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    archiveDb.close();
  }
}
async function clearDeletedLocalEvidence() {
  const ids = new Set(config.deletedInspectionIds || []);
  const purgeStore = (database, name) =>
    new Promise((resolve, reject) => {
      if (!database?.objectStoreNames.contains(name)) return resolve();
      const tx = database.transaction(name, 'readwrite');
      const request = tx.objectStore(name).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const draft = cursor.value;
        if (
          ids.has(draft.id) ||
          (draft.resetVersion || 0) < (config.resetVersions?.[draft.machineId] || 0)
        ) {
          ids.add(draft.id);
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  await purgeStore(db, 'sessions');
  await purgeStore(db, 'archives');
  const archiveDb = await openArchiveDatabase();
  try {
    await purgeStore(archiveDb, 'archives');
  } finally {
    archiveDb.close();
  }
  if (ids.size) await removeInspectionVideos(ids);
}

async function deleteAndStartFresh() {
  if (locked()) return;
  if (
    !window.confirm(
      `Delete all saved inspections for ${machine.name}, including photos, audio, videos and reports, and start fresh? This cannot be undone.`,
    )
  )
    return;
  busy = true;
  resetting = true;
  updateButtons();
  clearTimeout(saveTimer);
  const machineId = machine.id;
  try {
    stopSpeaking();
    await localQueue.catch(() => {});
    await serverQueue.catch(() => {});
    const result = await api('/api/inspections/reset', {
      machineId,
      inspectionId: session.id,
      resetVersion: session.resetVersion || 0,
    });
    config.resetVersions ||= {};
    config.resetVersions[machineId] = result.resetVersion;
    config.deletedInspectionIds = [
      ...new Set([...(config.deletedInspectionIds || []), ...result.deletedInspectionIds]),
    ];
    // Replace the in-memory draft before another visibility or online event can save it.
    session = blankSession(machineId);
    previousDraft = null;
    await clearDeletedLocalEvidence();
    walk.pendingBlobs.clear();
    $('report').classList.add('hidden');
    $('inspection').classList.remove('hidden');
    $('inspection').classList.remove('bike-review-mode');
    $('checklistUpdate').classList.add('hidden');
    renderItem();
    walk.refresh();
    resetting = false;
    await persist();
    showError('');
    $('walkStatus').textContent = 'Old inspections deleted. Ready for a fresh recording.';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (error) {
    showError(
      `Could not finish the reset: ${error.message}. Refresh the portal before recording again.`,
    );
  } finally {
    resetting = false;
    busy = false;
    updateButtons();
  }
}

function downloadJSON(data, name) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function getSession(id) {
  if (!db) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = db.transaction('sessions').objectStore('sessions').get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function persist() {
  clearTimeout(saveTimer);
  if (!session || resetting) return Promise.resolve();
  const epoch = ++saveEpoch;
  const snapshot = structuredClone(session);
  $('saveStatus').textContent = 'Saving draft…';
  localQueue = localQueue
    .catch(() => {})
    .then(async () => {
      let local = false;
      try {
        if (db)
          await new Promise((resolve, reject) => {
            const tx = db.transaction('sessions', 'readwrite');
            tx.objectStore('sessions').put(snapshot);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
          });
        local = Boolean(db);
      } catch {}
      $('saveStatus').textContent = local
        ? 'Saved on phone · syncing records…'
        : 'Phone storage unavailable · saving server record…';
      // Persist immediately on the phone; a slow server cannot delay the next checklist item.
      serverQueue = recordSync
        .enqueue(snapshot)
        .then(async (result) => {
          if (session?.id === snapshot.id) {
            lastSyncError = null;
            session.serverRevision = result.serverRevision;
          }
          if (session?.id === snapshot.id && db) {
            // Keep the current phone evidence; only refresh its acknowledged revision.
            try {
              await new Promise((resolve, reject) => {
                const tx = db.transaction('sessions', 'readwrite');
                tx.objectStore('sessions').put(structuredClone(session));
                tx.oncomplete = resolve;
                tx.onerror = () => reject(tx.error);
                tx.onabort = () => reject(tx.error);
              });
            } catch {
              local = false;
            }
          }
          if (session?.id === snapshot.id && epoch === saveEpoch)
            $('saveStatus').textContent = local
              ? 'Saved on phone and in inspection records'
              : 'Saved on server · phone storage unavailable';
        })
        .catch((error) => {
          if (session?.id === snapshot.id) lastSyncError = error;
          if (session?.id === snapshot.id && epoch === saveEpoch) {
            $('saveStatus').textContent =
              error.code === 'revision_conflict'
                ? 'Save conflict · export draft, then start a new inspection'
                : local
                  ? 'Saved on phone · server sync pending'
                  : 'Save failed · export your evidence before closing';
            if (error.code === 'revision_conflict') showError(error.message);
          }
        });
    });
  return localQueue;
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persist, 350);
}
function changed() {
  delete session.computedReport;
  delete session.certifiedAt;
  delete session.certifiedBy;
  delete entry().autoGenerated;
  invalidate(entry());
  renderResult();
  renderChecklist();
  updateButtons();
  scheduleSave();
}
function renderChecklist() {
  if (!session) return;
  const requiredItems = machine.items.filter((i) => i.required !== false),
    count = requiredItems.filter((i) => session.entries[i.id]?.confirmed).length;
  $('progressText').textContent = `${count} of ${requiredItems.length} required fields reviewed`;
  $('progressBar').value = count;
  $('progressBar').max = requiredItems.length;
  let section = '';
  $('checklist').innerHTML = machine.items
    .map((i, index) => {
      const e = session.entries[i.id],
        presentation = checklistPresentation(i, e);
      let heading = '';
      if (i.section !== section) {
        section = i.section;
        heading = `<div class="nav-section">${escape(section)}</div>`;
      }
      return `${heading}
        <button
          class="check-item ${index === session.activeIndex ? 'active' : ''} ${
            presentation.safety ? 'safety-item' : ''
          }"
          data-index="${index}"
          ${locked() ? 'disabled' : ''}
        >
          <span class="check-dot ${presentation.state}">${presentation.symbol || index + 1}</span>
          <span class="check-copy">${presentation.safety ? `<mark>${escape(i.title)}</mark>` : escape(i.title)}<br><small>${escape(presentation.label)}</small>${e?.claim ? `<small class="check-evidence">🎙 ${escape(e.claim.slice(0, 120))}</small>` : ''}${e?.visualFinding || e?.result?.visualObservation ? `<small class="check-evidence">📷 ${escape((e.visualFinding || e.result.visualObservation).slice(0, 120))}</small>` : ''}${e?.evidenceConflict ? '<small class="check-conflict">⚠ Speech and visual disagree</small>' : ''}</span>
          <span class="check-meta"><span class="check-sources">${presentation.sources}</span>${
            presentation.severity
              ? `<span class="severity-tag severity-${escape(presentation.severity)}">${escape(presentation.severity)}</span>`
              : ''
          }<span class="check-pill ${presentation.state}">${presentation.code}</span></span>
        </button>`;
    })
    .join('');
  const scroll = $('phaseNav').scrollLeft,
    sections = [...new Set(machine.items.map((i) => i.section))],
    names = {
      'Safety-Pre': 'Safety',
      Visual: 'Visual',
      Fluids: 'Fluids',
      Lubrication: 'Lubrication',
      'Pre-Op': 'Pre-op',
      'Safety-Post': 'Safety post',
      'Post-Op': 'Post-op',
      'Inspection details': 'Details',
      'Safety Events': 'Events',
      'Telematics Event': 'Telematics',
      'Supervisor Report': 'Supervisor',
      ...machineProfile(machine).sectionLabels,
    };
  $('phaseNav').innerHTML = sections
    .map((section) => {
      const rows = machine.items.filter((i) => i.section === section),
        done = rows.filter((i) => session.entries[i.id]?.confirmed).length;
      const activeClass = item().section === section ? 'active' : '';
      const disabledAttribute = locked() ? 'disabled' : '';
      return `
        <button
          data-section="${escape(section)}"
          class="${activeClass}"
          ${disabledAttribute}
        >
          ${escape(names[section] || section)}
          <small>${done}/${rows.length}</small>
        </button>`;
    })
    .join('');
  $('phaseNav').scrollLeft = scroll;
}
function renderResult() {
  const r = entry().result;
  $('result').className = r ? `result ${r.result}` : 'result hidden';
  if (!r) {
    $('result').innerHTML = '';
    return;
  }

  const checklistMatch = r.checklistMatch
    ? `<p><strong>Checklist alignment:</strong> ${escape(
        matchLabels[r.checklistMatch] || matchLabels.unclear,
      )}</p>`
    : '';
  const matchedRow = r.checklistTitle
    ? `<dt>Matched checklist row</dt>
       <dd>${escape(r.checklistSection)} · ${escape(r.checklistTitle)}${
         r.sourceDocument
           ? ` · ${escape(r.sourceDocument)}${r.sourcePage ? ` page ${escape(r.sourcePage)}` : ''}`
           : ''
       }</dd>`
    : '';
  const optionalDetails = [
    r.limitations ? `<dt>Limits</dt><dd>${escape(r.limitations)}</dd>` : '',
    r.possibleFault ? `<dt>Possible concern</dt><dd>${escape(r.possibleFault)}</dd>` : '',
    r.location ? `<dt>Location</dt><dd>${escape(r.location)}</dd>` : '',
  ].join('');
  const evidenceDecision = combineEvidenceAssessment(item(), entry());
  const conflictActions = evidenceDecision.conflict
    ? `<div class="evidence-conflict-actions" role="group" aria-label="Resolve speech and visual evidence conflict">
        <p><strong>Evidence conflict:</strong> the spoken statement and photo disagree. Check the component, location and condition before confirming.</p>
        <div class="button-row">
          <button type="button" class="button danger" data-conflict-resolution="sr">Mark service required</button>
          <button type="button" class="button secondary" data-conflict-resolution="ok">Resolve as OK</button>
        </div>
      </div>`
    : '';

  $('result').innerHTML = `
    <div class="result-title">${escape(labels[r.result])}</div>
    ${checklistMatch}
    <p>${escape(r.explanation)}</p>
    <dl>
      ${matchedRow}
      <dt>Visible evidence</dt>
      <dd>${escape(r.visualObservation)}</dd>
      ${optionalDetails}
    </dl>
    <p>${escape(r.nextAction)}</p>
    <p class="small">
      <strong>AI suggestion only.</strong> It does not pass the check, verify hidden conditions,
      or authorize operation.
    </p>
    ${conflictActions}`;
}

function resolveEvidenceConflict(resolution) {
  if (locked()) return;
  const current = entry();
  delete session.computedReport;
  delete session.certifiedAt;
  delete session.certifiedBy;
  delete current.autoGenerated;
  current.confirmed = false;
  current.confirmedAt = null;
  if (resolution === 'sr') {
    current.visualConflictResolution = 'sr';
    current.reportedIssue = true;
    current.speechReportedIssue = true;
    current.outcome = 'fault';
    current.evidenceDisposition = 'sr';
    current.severity ||= current.speechSeverity || 'moderate';
  } else if (resolution === 'ok') {
    current.visualConflictResolution = 'ok';
    current.reportedIssue = false;
    current.speechReportedIssue = false;
    current.outcome = 'observed';
    current.evidenceDisposition = 'ok';
    delete current.severity;
  } else return;
  applyEvidenceDecision(current, item());
  renderResult();
  renderChecklist();
  renderItem();
  scheduleSave();
}
function updateButtons() {
  if (!session) return;
  const e = entry(),
    ready = readyToConfirm(e, item()),
    last = e.audioClips?.at(-1),
    nextStep = nextInspectionStep(e, item(), config.aiConfigured);
  $('record').disabled = (voiceBusy && !listening) || busy || walkBusy || lineCameraStarting;
  walk?.setExternalLocked(busy || voiceBusy || listening || photoBusy);
  $('uploadAudio').disabled = voiceBusy || listening || busy || walkBusy;
  $('audioInput').disabled = voiceBusy || listening || busy || walkBusy;
  $('reviewAudio').disabled = locked() || !(e.audioClips || []).some(clipNeedsReview);
  $('audioTranscriptReview')
    .querySelectorAll('button, textarea')
    .forEach((control) => (control.disabled = locked()));
  // Photo capture stays enabled while audio is recording OR being transcribed.
  for (const id of ['takePhoto', 'choosePhoto', 'photoInput', 'inlineCamera'])
    $(id).disabled = busy || photoBusy;
  $('description').disabled = busy || walkBusy;
  $('description').readOnly = listening || voiceBusy;
  $('operatorIssue').disabled = busy || walkBusy;
  for (const id of ['fieldOutcome', 'faultSeverity', 'faultLocation']) $(id).disabled = locked();
  for (const id of ['fluidLevel', 'fluidAdded', 'fluidUnit']) $(id).disabled = locked();
  $('verify').disabled =
    !ready ||
    !photosFor(e).length ||
    locked() ||
    !config.aiConfigured ||
    item().type === 'functional';
  $('verify').textContent = busy
    ? 'Interpreting photo…'
    : !$('visionFailure').classList.contains('hidden')
      ? 'Retry AI review'
      : 'Compare photo with AI';
  $('saveNext').disabled = locked();
  $('skipAI').classList.toggle('hidden', nextStep.kind !== 'ai');
  $('skipAI').disabled = locked();
  for (const id of [
    'previous',
    'skipNext',
    'overviewButton',
    'reportButton',
    'newInspection',
    'deleteInspection',
    'homeButton',
    'readAloud',
  ])
    $(id).disabled = locked();
  $('previous').disabled = locked() || session.activeIndex === 0;
  $('saveNext').textContent = busy
    ? 'Interpreting photos…'
    : nextStep.kind === 'save' && session.activeIndex === machine.items.length - 1
      ? 'I reviewed · view report'
      : nextStep.label;
  $('actionHint').textContent = nextStep.hint;
  const capturing = listening || voiceBusy || walk?.recording || walk?.working;
  for (const id of ['previous', 'saveNext', 'skipNext'])
    $(id).classList.toggle('hidden', capturing);
  $('quickRecord').classList.toggle('hidden', !capturing);
  $('quickPhoto').classList.toggle('hidden', !capturing);
  $('quickRecord').textContent = listening || walk?.recording ? 'Stop dictation' : 'Finalizing…';
  $('quickRecord').disabled = !listening && !walk?.recording;
  $('quickPhoto').disabled = busy || photoBusy;
  document.querySelector('.bottom-actions').classList.toggle('capturing', capturing);
  $('compareHint').textContent = busy
    ? 'Comparing your reviewed statement, every attached photo and this exact checklist row…'
    : voiceBusy
      ? 'Finalizing a context-aware transcript. Review it before AI comparison.'
      : listening
        ? 'Live words are provisional. Stop, review the transcript, and attach clear photos before comparison.'
        : item().type === 'functional'
          ? 'Photo AI is disabled for functional tests. Record the result under the approved site procedure; a photograph cannot prove a test was performed.'
          : !config.aiConfigured
            ? 'AI review is unavailable until GEMINI_API_KEY is configured. You can still record and review all evidence manually.'
            : !ready
              ? 'Enter or review a statement and attach at least one clear photo to request AI evidence review.'
              : `Ready to compare against ${item().section} · ${item().title}.`;
  $('confirmHint').textContent = e.confirmed
    ? 'Recorded. Editing evidence requires review again.'
    : e.result
      ? 'Read the AI suggestion, check the actual evidence, then tap “I reviewed · save & next”.'
      : item().type === 'functional'
        ? 'Complete the approved functional test before saving your operator attestation.'
        : 'Review the statement and every photo before saving. AI comparison is advisory.';
  $('liveBadge').textContent = listening ? 'LIVE' : voiceBusy ? 'PROCESSING' : 'READY';
  $('liveBadge').classList.toggle('active', listening);
  $('safetyIssueNotice').classList.toggle('hidden', !e.reportedIssue || !item().critical);
  $('safetyIssueNotice').textContent =
    machine.sourceSafetyNote || 'Review safety concerns before operating this machine.';
  $('cameraDictation').classList.toggle('hidden', !listening && !walk?.recording);
  $('cameraStopVoice').disabled = !listening && !walk?.recording;
}
function renderAudio() {
  const clips = entry().audioClips || [];
  $('audioEvidence').classList.toggle('hidden', !clips.length);
  const pending = clips.filter(clipNeedsReview).length;
  $('audioMeta').textContent =
    `${clips.length} recording${clips.length === 1 ? '' : 's'} · ${pending ? `${pending} need review` : 'all reviewed'}`;
  $('audioTranscriptReview').innerHTML = clips
    .map((clip, index) => {
      const state = !clip.transcribed
        ? 'Transcript pending'
        : clip.transcriptApplied === false
          ? 'Transcript needs review'
          : clip.reviewed
            ? 'Reviewed'
            : 'Transcript ready · check wording';
      const date = clip.createdAt ? new Date(clip.createdAt).toLocaleString() : '';
      return `
        <section class="audio-clip" data-audio-clip="${index}">
          <div class="audio-clip-heading">
            <strong>Recording ${index + 1}</strong>
            <span class="muted small">${escape(date)} · ${escape(state)}</span>
          </div>
          <audio controls preload="metadata" src="${escape(clip.audio)}"></audio>
          <p>${highlightedTranscript(clip)}</p>
          <p class="small muted">${escape(captureDiagnostics(clip))}</p>
          ${clip.requiresReview && !clip.reviewed ? '<p>Check highlighted words, negations and numbers against the original recording before confirming this field.</p>' : ''}
          <label class="audio-transcript-label">
            Editable transcript
            <textarea class="audio-transcript-editor" rows="3" maxlength="12000">${escape(clip.text || '')}</textarea>
          </label>
          ${clip.reviewReason ? `<p class="audio-review-reason" role="status">${escape(clip.reviewReason)}</p>` : ''}
          <div class="audio-clip-actions">
            ${!clip.transcribed ? '<button class="text-button" data-audio-action="retry">Retry transcript</button>' : ''}
            <button class="text-button" data-audio-action="save">Save transcript edit</button>
            <button class="text-button danger-button" data-audio-action="delete">Delete recording</button>
          </div>
        </section>`;
    })
    .join('');
}
async function captureLineFrame(itemId) {
  const video = $('lineVideo'),
    target = machine.items.find((candidate) => candidate.id === itemId);
  if (!lineCameraStream || !video.videoWidth || !target)
    throw new Error('The live camera frame is not ready yet.');
  const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight)),
    canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  const capturedAt = new Date().toISOString(),
    elapsedSeconds = Math.floor((Date.now() - lineCameraStartedAt) / 1000),
    image = canvas.toDataURL('image/jpeg', 0.58);
  const frame = {
    image,
    capturedAt,
    elapsedSeconds,
    transcript: (session.entries[itemId]?.claim || '').slice(-1200),
  };
  if (!attachTimedFrame(session, itemId, frame)) {
    stopLineCamera();
    return;
  }
  changed();
  renderPhotos();
  await persist();
  $('lineCameraStatus').textContent =
    `${photosFor(session.entries[itemId]).length} frames saved to ${target.title} · ${new Date(capturedAt).toLocaleTimeString()}.`;
}
function waitForLineVideo(video, timeout = 10000) {
  if (video.readyState >= 2 && video.videoWidth) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', ready);
      video.removeEventListener('loadeddata', ready);
      video.removeEventListener('error', failed);
    };
    const ready = () => {
      if (video.videoWidth) {
        cleanup();
        resolve();
      }
    };
    const failed = () => {
      cleanup();
      reject(new Error('The camera preview could not load.'));
    };
    timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          'The camera preview did not become ready. Check camera permission and try again.',
        ),
      );
    }, timeout);
    video.addEventListener('loadedmetadata', ready);
    video.addEventListener('loadeddata', ready);
    video.addEventListener('error', failed);
    ready();
  });
}
async function startLineCamera(itemId) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
    throw new Error(
      'Combined voice and camera needs a secure HTTPS connection. Use the separate audio/photo controls if HTTPS is unavailable.',
    );
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
    audio: false,
  });
  if (item().id !== itemId || !session) {
    stream.getTracks().forEach((track) => track.stop());
    return false;
  }
  lineCameraStream = stream;
  lineCameraStartedAt = Date.now();
  $('lineVideo').srcObject = stream;
  $('lineVideo').classList.remove('hidden');
  $('lineCameraStop').classList.remove('hidden');
  stream.getVideoTracks()[0]?.addEventListener(
    'ended',
    () => {
      if (lineCameraStream !== stream) return;
      clearTimeout(lineCameraTimer);
      lineCameraTimer = null;
      lineCameraStream = null;
      $('lineVideo').srcObject = null;
      $('lineVideo').classList.add('hidden');
      $('lineCameraStop').classList.add('hidden');
      $('lineCameraStatus').textContent =
        'Camera disconnected by the browser. Audio recording continues; add a photo when the camera is available.';
    },
    { once: true },
  );
  const video = $('lineVideo');
  try {
    await video.play();
    await waitForLineVideo(video);
  } catch (error) {
    stopLineCamera();
    throw error;
  }
  if (lineCameraStream !== stream) {
    return false;
  }
  $('lineCameraStatus').textContent =
    'Camera on. Keep this check in frame; a timestamped still is saved every 10 seconds.';
  return true;
}
function stopLineCamera() {
  clearTimeout(lineCameraTimer);
  lineCameraTimer = null;
  const stream = lineCameraStream;
  lineCameraStream = null;
  stream?.getTracks().forEach((track) => track.stop());
  if ($('lineVideo')) {
    $('lineVideo').srcObject = null;
    $('lineVideo').classList.add('hidden');
  }
  $('lineCameraStop')?.classList.add('hidden');
  if ($('lineCameraStatus') && session)
    $('lineCameraStatus').textContent =
      `Camera off. ${photosFor(entry()).length} frame(s) saved to this check; the transcript remains editable.`;
}
function scheduleLineFrame(itemId) {
  clearTimeout(lineCameraTimer);
  lineCameraTimer = setTimeout(async () => {
    lineCameraTimer = null;
    if (!lineCameraStream) return;
    try {
      await captureLineFrame(itemId);
      if (lineCameraStream) scheduleLineFrame(itemId);
    } catch (error) {
      stopLineCamera();
      const message = `Camera snapshot stopped: ${error.message} Audio recording continues.`;
      $('lineCameraStatus').textContent = message;
      showError(message);
    }
  }, 10000);
}
async function startLineRecording() {
  if (listening) {
    await voice.stop();
    return;
  }
  const itemId = item().id;
  lineCameraStarting = true;
  updateButtons();
  showError('');
  try {
    let cameraReady = false;
    try {
      cameraReady = await startLineCamera(itemId);
      if (!cameraReady) return;
    } catch (error) {
      stopLineCamera();
      $('lineCameraStatus').textContent =
        `Camera unavailable. Attempting audio-only recording. ${error.message}`;
      showError(
        `Camera unavailable: ${error.message} Audio-only recording will continue if microphone access is granted; add a photo separately when possible.`,
      );
    }
    await voice.start('browser');
    if (!listening) {
      stopLineCamera();
      return;
    }
    if (cameraReady) {
      try {
        await captureLineFrame(itemId);
        if (lineCameraStream) scheduleLineFrame(itemId);
      } catch (error) {
        stopLineCamera();
        const message = `Camera snapshot failed: ${error.message} Audio recording continues.`;
        $('lineCameraStatus').textContent = message;
        showError(message);
      }
    }
  } catch (error) {
    stopLineCamera();
    showError(error.message || 'Could not start this line-item recording.');
  } finally {
    lineCameraStarting = false;
    updateButtons();
  }
}
function renderPhotos() {
  const photos = photosFor(entry());
  $('photoCount').textContent = `${photos.length} photo${photos.length === 1 ? '' : 's'}`;
  $('photoGallery').innerHTML = photos
    .map(
      (photo, index) =>
        `<div class="photo-tile">
          <img
            src="${escape(photo.image)}"
            loading="lazy"
            alt="Inspection photo ${index + 1} for ${escape(item().title)}"
          >
          <button
            data-remove="${index}"
            aria-label="Remove photo ${index + 1}"
            ${busy ? 'disabled' : ''}
          >×</button>
          <span>View ${index + 1} · ${escape(photo.photoInfo || 'Photo attached')}</span>
        </div>`,
    )
    .join('');
  const warnings = photos
    .map((p, i) => (p.photoWarning ? `Photo ${i + 1}: ${p.photoWarning}` : ''))
    .filter(Boolean)
    .join(' ');
  $('photoWarning').textContent = warnings;
  $('photoWarning').classList.toggle('hidden', !warnings);
}
function renderItem() {
  const i = item(),
    e = entry();
  $('visionFailure').textContent = '';
  $('visionFailure').classList.add('hidden');
  $('visionLoading').classList.add('hidden');
  $('itemTitle').textContent = i.title;
  $('itemCount').textContent =
    `CHECK ${session.activeIndex + 1} OF ${machine.items.length} · ${i.section.toUpperCase()}`;
  const itemFrames =
    session.walkthrough?.videoSnapshots?.filter((frame) => frame.itemId === i.id).length || 0;
  $('lineCameraStatus').textContent = itemFrames
    ? `${itemFrames} timestamped frame(s) saved to this check. Record to capture more.`
    : 'Camera frames will be saved to this checklist item while recording.';
  $('criticalBadge').classList.toggle('hidden', !i.critical);
  $('functionalNotice').classList.toggle('hidden', i.type !== 'functional');
  $('prompt').textContent = i.prompt;
  $('photoHint').textContent = i.photoHint;
  $('fieldOutcome').value = e.outcome || 'observed';
  $('faultSeverity').value = e.severity || 'moderate';
  $('faultFields').dataset.severity = e.severity || 'moderate';
  $('faultLocation').value = e.faultLocation || '';
  $('faultFields').classList.toggle('hidden', !e.reportedIssue);
  $('description').value = e.claim || '';
  $('operatorIssue').checked = Boolean(e.reportedIssue);
  $('autoRead').checked = Boolean(session.autoRead);
  $('speechStatus').textContent = e.audioClips?.at(-1)?.transcribed
    ? 'Transcript ready. Review the words before saving.'
    : 'Your words appear here while you speak.';
  $('components').innerHTML = (i.components || [i.title])
    .map((part) => `<li>${escape(part)}</li>`)
    .join('');
  $('sourceReference').textContent =
    `${i.source?.document || machine.sourceDocument}${i.source?.page ? ` · page ${i.source.page}` : ''} · ${i.source?.section || i.section}`;
  $('photoTitle').textContent = i.photoRequired ? 'Photograph this check' : 'Supporting photo';
  $('photoRequirement').textContent = i.sourcePhotoRequired
    ? 'Required by the source form'
    : i.photoRequired
      ? 'Photo evidence for this visual check'
      : 'Optional for this check';
  $('photoCard').classList.toggle('photo-card-optional', !i.photoRequired);
  $('fluidFields').classList.toggle('hidden', i.section !== 'Fluids');
  $('fluidLevel').value = e.fluid?.level || '';
  $('fluidAdded').value = e.fluid?.added ?? '';
  $('fluidUnit').value = e.fluid?.unit || 'gal';
  renderPhotos();
  renderAudio();
  renderResult();
  renderChecklist();
  updateButtons();
}
function stopSpeaking() {
  summarySpeechToken += 1;
  promptAudio?.pause();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}
function speakSummary(text) {
  stopSpeaking();
  if (!('speechSynthesis' in window)) {
    showError(
      'This browser does not support spoken checklist summaries. Read the visible summary below.',
    );
    return;
  }
  const token = summarySpeechToken;
  const lines = String(text || '')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  let index = 0;
  const next = () => {
    if (token !== summarySpeechToken || index >= lines.length) return;
    const utterance = new SpeechSynthesisUtterance(lines[index++]);
    utterance.lang = 'en-US';
    utterance.rate = 0.92;
    utterance.onend = next;
    utterance.onerror = () =>
      showError('Spoken summary stopped. The complete text remains visible.');
    speechSynthesis.speak(utterance);
  };
  next();
}
async function readAloud() {
  stopSpeaking();
  if (locked()) return;
  const binding = { machineId: machine.id, itemId: item().id };
  busy = true;
  updateButtons();
  try {
    const result = await api('/api/read-aloud', binding);
    promptAudio = new Audio(result.audio);
    await promptAudio.play();
  } catch (error) {
    if ('speechSynthesis' in window) {
      const utterance = new SpeechSynthesisUtterance(`${item().title}. ${item().prompt}`);
      utterance.lang = 'en-US';
      utterance.rate = 0.95;
      speechSynthesis.speak(utterance);
    } else showError(error.message);
  } finally {
    busy = false;
    updateButtons();
  }
}
function boundEntry(binding) {
  if (!session || binding.inspectionId !== session.id || binding.machineId !== machine.id)
    throw new Error(
      'Recording belongs to another inspection. Return to its machine before retrying.',
    );
  return (session.entries[binding.itemId] ||= {
    claim: '',
    photos: [],
    image: '',
    confirmed: false,
  });
}
function initializeVoice() {
  voice = new VoiceCapture({
    getBinding: () => ({
      machineId: machine.id,
      itemId: item().id,
      inspectionId: session.id,
    }),
    getText: () => entry().claim,
    canAddClip: () => !entry().audioClips || entry().audioClips.length < 12,
    stopReadAloud: stopSpeaking,
    onBusy: (value) => {
      voiceBusy = value;
      updateButtons();
      renderChecklist();
    },
    onRecording: (value) => {
      listening = value;
      if (!value) stopLineCamera();
      document.body.classList.toggle('live-capture', value);
      $('record').classList.toggle('recording', value);
      $('recordLabel').textContent = value ? 'Stop recording' : 'Record this check';
      $('recordTime').classList.toggle('hidden', !value);
      $('micLevel').classList.toggle('hidden', !value);
      clearInterval(recordTimer);
      if (value) {
        $('cameraTranscript').textContent = 'Listening…';
        recordStarted = Date.now();
        const tick = () => {
          const seconds = Math.floor((Date.now() - recordStarted) / 1000);
          $('recordTime').textContent =
            String(Math.floor(seconds / 60)).padStart(2, '0') +
            ':' +
            String(seconds % 60).padStart(2, '0');
        };
        tick();
        recordTimer = setInterval(tick, 500);
        $('description').scrollIntoView({
          block: 'center',
          behavior: 'smooth',
        });
      }
      updateButtons();
      renderChecklist();
    },
    onLevel: (value) => {
      $('micLevel').value = value;
    },
    onPartial: (result, binding, baseClaim) => {
      $('description').value = [baseClaim.trim(), `[Live draft] ${result.text}`]
        .filter(Boolean)
        .join('\n')
        .slice(0, 4000);
      $('description').scrollTop = $('description').scrollHeight;
      $('cameraTranscript').textContent = result.text;
    },
    onStatus: (message) => {
      $('speechStatus').textContent = message;
    },
    onError: showError,
    onEvidenceUpdated: () => {
      $('description').value = entry().claim || '';
      renderAudio();
      persist();
    },
    onClip: (clip, binding) => {
      (boundEntry(binding).audioClips ||= []).push(clip);
      changed();
      $('audioEvidence').open = true;
      renderAudio();
      persist();
    },
    onTranscript: (result, clip, binding) => {
      const target = boundEntry(binding);
      appendTranscript(target, clip, result);
      if (clip.transcriptApplied === false) showError(clip.reviewReason);
      $('description').value = entry().claim;
      if (clip.transcriptApplied === false) $('audioEvidence').open = true;
      (clip.transcriptApplied === false ? $('audioEvidence') : $('description')).scrollIntoView({
        block: 'center',
        behavior: 'smooth',
      });
      renderAudio();
      renderResult();
      renderChecklist();
      updateButtons();
      persist();
      if (clip.transcriptApplied !== false && target.claim.trim()) {
        const assessedText = target.claim;
        api('/api/assess-item', {
          machineId: binding.machineId,
          itemId: binding.itemId,
          text: assessedText,
        })
          .then((assessment) => {
            if (target.claim !== assessedText) return;
            target.speechDisposition = assessment.disposition;
            target.speechSeverity = assessment.severity;
            target.speechReportedIssue = assessment.reportedIssue;
            applyEvidenceDecision(
              target,
              machine.items.find((candidate) => candidate.id === binding.itemId),
            );
            renderItem();
            persist();
          })
          .catch(() => {
            // The transcript remains a saved draft if deterministic assessment is unavailable.
          });
      }
    },
  });
}
async function processPhoto(file) {
  if (!file.type.startsWith('image/')) throw new Error('Choose a photo.');
  if (file.size > 12 * 1024 * 1024) throw new Error('Photo exceeds 12 MB. Choose a smaller image.');
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const ratio = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * ratio);
    canvas.height = Math.round(img.naturalHeight * ratio);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const thumb = document.createElement('canvas');
    thumb.width = thumb.height = 64;
    const sample = thumb.getContext('2d', { willReadFrequently: true });
    sample.drawImage(canvas, 0, 0, 64, 64);
    const pixels = sample.getImageData(0, 0, 64, 64).data;
    let light = 0;
    for (let n = 0; n < pixels.length; n += 4)
      light += 0.2126 * pixels[n] + 0.7152 * pixels[n + 1] + 0.0722 * pixels[n + 2];
    light /= pixels.length / 4;
    const warning = [];
    if (light < 24) warning.push('Very dark; retake with better lighting if safe.');
    if (Math.min(img.naturalWidth, img.naturalHeight) < 400)
      warning.push('Small image; fine details may be unclear.');
    return {
      id: crypto.randomUUID(),
      image: canvas.toDataURL('image/jpeg', 0.82),
      photoInfo: `${canvas.width} × ${canvas.height}`,
      photoWarning: warning.join(' '),
      capturedAt: new Date().toISOString(),
    };
  } catch {
    throw new Error('Cannot read this photo. Try JPEG, PNG or WebP.');
  } finally {
    URL.revokeObjectURL(src);
  }
}
async function addPhoto(file) {
  const photoId = captureItemId || item().id;
  const target = (session.entries[photoId] ||= {
    claim: '',
    photos: [],
    audioClips: [],
  });
  photoBusy = true;
  updateButtons();
  renderChecklist();
  try {
    const photo = await processPhoto(file);
    target.photos = [...photosFor(target), photo];
    delete target.image;
    invalidate(target);
    delete session.computedReport;
    delete session.certifiedAt;
    delete session.certifiedBy;
    renderItem();
    await persist();
  } finally {
    photoBusy = false;
    updateButtons();
    renderChecklist();
  }
}
async function selectMachine(id) {
  if (locked()) return;
  const selected = config.machines.find((m) => m.id === id);
  if (!selected) {
    showLanding();
    showError('Unknown machine link. Scan a valid machine QR or choose the correct asset.');
    return;
  }
  const priorMachine = machine,
    priorSession = session;
  busy = true;
  updateButtons();
  try {
    if (session) await persist();
    stopSpeaking();
    machine = selected;
    Object.assign(config, await api('/api/inspection-state'));
    await clearDeletedLocalEvidence();
    let saved;
    try {
      saved = await getSession(id);
    } catch {}
    // A phone resumes only its own draft, never the last inspection submitted by another operator.
    previousDraft = null;
    if (saved && saved.checklistVersion !== config.checklistVersion) {
      // Archive the old evidence before creating a record for the expanded checklist.
      await archiveDraft(saved);
      previousDraft = saved;
      session = blankSession(id);
      session.previousInspectionId = saved.id;
    } else {
      session = saved || blankSession(id);
      if (session.previousInspectionId && db)
        previousDraft = await getArchived(session.previousInspectionId);
    }
    $('checklistUpdate').classList.toggle('hidden', !previousDraft);
    session.activeIndex = Math.min(Math.max(session.activeIndex, 0), machine.items.length - 1);
    history.replaceState(null, '', `/inspect/${encodeURIComponent(id)}`);
    $('machineName').textContent = machine.name;
    const continuous = machine.captureMode === 'continuous';
    $('assetName').textContent = FLEET_PROFILES[machine.id]
      ? `${machine.site} · Asset ${machine.assetId} · ${machine.sourceDocument}`
      : continuous
        ? `Asset ${machine.assetId || machine.id} · Continuous video and voice walkaround`
        : `Asset ${machine.assetId || machine.id} · ${machine.sourceDocument} · ${machine.items.length} checks`;
    $('landing').classList.add('hidden');
    $('report').classList.add('hidden');
    $('inspection').classList.remove('hidden');
    $('inspection').classList.toggle('bike-continuous-mode', continuous);
    $('inspection').classList.toggle('fleet-continuous-mode', Boolean(FLEET_PROFILES[machine.id]));
    $('inspection').classList.remove('bike-review-mode');
    $('backToCapture').classList.add('hidden');
    document.querySelector('.advanced-walkthrough').open = continuous;
    applyMachineIdentity();
    showError('');
    busy = false;
    renderItem();
    walk.refresh();
    await persist();
    window.scrollTo({ top: 0 });
  } catch (error) {
    machine = priorMachine;
    session = priorSession;
    throw error;
  } finally {
    busy = false;
    if (session) updateButtons();
  }
}
function showLanding() {
  if (locked()) return;
  stopSpeaking();
  camera?.stop();
  if (session) walk?.stopVideo();
  $('landing').classList.remove('hidden');
  $('inspection').classList.add('hidden');
  $('report').classList.add('hidden');
  delete document.body.dataset.machineTheme;
  document.title = 'Preop Inspector';
  document.querySelector('meta[name="theme-color"]').content = '#1f2a33';
  history.replaceState(null, '', '/');
}
function navigate(index) {
  if (locked()) return;
  stopSpeaking();
  session.activeIndex = Math.max(0, Math.min(index, machine.items.length - 1));
  renderItem();
  persist();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (session.autoRead) readAloud();
}
function openInspectionField(id) {
  const index = machine.items.findIndex((field) => field.id === id);
  if (index < 0 || locked()) return;
  stopSpeaking();
  $('report').classList.add('hidden');
  $('inspection').classList.remove('hidden');
  if (machine.captureMode === 'continuous') {
    $('inspection').classList.add('bike-review-mode');
    $('backToCapture').classList.remove('hidden');
  }
  navigate(index);
  $('itemTitle').scrollIntoView({ block: 'start' });
}
function itemStatus(i, e) {
  if (!e?.confirmed)
    return e?.claim || photosFor(e || {}).length ? 'Draft · not confirmed' : 'Not recorded';
  if (e.reportedIssue) return 'Operator-reported issue';
  if (i.type === 'functional') return 'Operator attestation';
  if (!e.result) return 'Manual review required';
  return labels[e.result.result];
}
async function showReport() {
  if (locked()) return;
  stopSpeaking();
  walk?.stopVideo();
  busy = true;
  updateButtons();
  showError('');
  try {
    await persist();
    const result = await api('/api/report', session);
    session.computedReport = result;
    $('inspection').classList.add('hidden');
    $('report').classList.remove('hidden');
    $('report').innerHTML = renderInspectionReport(machine, session, result);
    $('backToInspection').onclick = () => {
      $('report').classList.add('hidden');
      $('inspection').classList.remove('hidden');
      $('inspection').classList.remove('bike-review-mode');
      $('backToCapture').classList.add('hidden');
      renderItem();
      window.scrollTo({ top: 0 });
    };
    $('printReport').onclick = () => window.print();
    const reportViews = $('report').querySelectorAll('[data-report-view]');
    const reportPanels = $('report').querySelectorAll('[data-report-panel]');
    for (const button of reportViews) {
      button.onclick = () => {
        for (const view of reportViews) view.setAttribute('aria-pressed', String(view === button));
        for (const panel of reportPanels)
          panel.hidden = panel.dataset.reportPanel !== button.dataset.reportView;
      };
    }
    $('certifyReport').onclick = async () => {
      if (!(result.certificationReady ?? result.complete) || session.certifiedAt) return;
      session.certifiedAt = new Date().toISOString();
      session.certifiedBy = 'operator';
      await persist();
      await serverQueue;
      if (lastSyncError) {
        delete session.certifiedAt;
        delete session.certifiedBy;
        showError(`Certification was not saved: ${lastSyncError.message}`);
        return;
      }
      await showReport();
    };
    $('readSummaryAloud').onclick = () =>
      speakSummary(result.verbalSummaryText || result.readoutText || result.summary);
    $('stopSummaryReadout').onclick = stopSpeaking;
    $('readoutExceptionsOnly').onclick = () =>
      $('report')
        .querySelectorAll('[data-readout-status]')
        .forEach(
          (row) => (row.hidden = !['sr', 'draft', 'unknown'].includes(row.dataset.readoutStatus)),
        );
    $('readoutShowAll').onclick = () =>
      $('report')
        .querySelectorAll('[data-readout-status]')
        .forEach((row) => (row.hidden = false));
    $('deleteInspectionReport').onclick = deleteAndStartFresh;
    $('exportReport').onclick = () =>
      downloadJSON(
        {
          ...session,
          machineName: machine.name,
          assetId: machine.assetId,
          exportedAt: new Date().toISOString(),
        },
        `inspection-${machine.id}-${session.id}.json`,
      );
    $('report')
      .querySelectorAll('[data-item]')
      .forEach((button) => (button.onclick = () => openInspectionField(button.dataset.item)));
    window.scrollTo({ top: 0 });
  } catch (error) {
    showError('Report unavailable: ' + error.message + '. Use Export draft to keep your evidence.');
  } finally {
    busy = false;
    updateButtons();
  }
}
function openPhotoFor(id) {
  captureItemId = id;
  camera.open('photo');
  $('cameraTarget').textContent = 'Photo for: ' + machine.items.find((i) => i.id === id).title;
}
function initializeWalkthrough() {
  walk = new Walkthrough({
    context: () => ({ machine, session }),
    api,
    report: showReport,
    save: scheduleSave,
    checkpoint: persist,
    error: showError,
    isLocked: locked,
    photoBusy: () => photoBusy,
    stopReadAloud: stopSpeaking,
    lock: (value) => {
      walkBusy = value;
      updateButtons();
      renderChecklist();
    },
    cameraText: (text) => {
      $('cameraTranscript').textContent = text;
    },
    photo: openPhotoFor,
    open: openInspectionField,
    toggleReview: () => {
      if (walk.sessionRecording || walk.recording || walk.working) {
        showError('Stop the continuous recording before reviewing checklist fields.');
        return;
      }
      const reviewing = $('inspection').classList.toggle('bike-review-mode');
      $('backToCapture').classList.toggle('hidden', !reviewing);
      $('walkReviewFields').textContent = reviewing
        ? 'Back to continuous camera'
        : 'Review captured checks';
      (reviewing ? $('itemTitle') : $('walkthrough')).scrollIntoView({
        block: 'start',
        behavior: 'smooth',
      });
    },
    changed: () => {
      delete session.computedReport;
      renderItem();
      persist();
    },
  });
}
function generateLabels() {
  try {
    const url = new URL($('portalAddress').value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
      throw new Error('Use the portal’s HTTP or HTTPS address.');
    $('qrLabels').replaceChildren();
    for (const m of config.machines) {
      const target = new URL(`/inspect/${m.id}`, url.origin).href,
        qr = window.qrcode(0, 'M');
      qr.addData(target);
      qr.make();
      const size = qr.getModuleCount(),
        scale = 6,
        margin = 4,
        canvas = document.createElement('canvas');
      canvas.width = canvas.height = (size + margin * 2) * scale;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#000';
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
          if (qr.isDark(y, x))
            ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
      const card = document.createElement('div');
      card.className = 'qr-label';
      card.innerHTML = `<strong>${escape(m.name)}</strong><p>Asset ${escape(m.assetId || m.id)}</p>`;
      card.append(canvas);
      const link = document.createElement('a');
      link.href = target;
      link.textContent = target;
      card.append(link);
      const download = document.createElement('a');
      download.className = 'button secondary full';
      download.href = canvas.toDataURL('image/png');
      download.download = `QR-${m.assetId || m.id}.png`;
      download.textContent = 'Download QR label';
      card.append(download);
      $('qrLabels').append(card);
    }
    showError('');
  } catch (error) {
    showError(error.message);
  }
}
async function scanPhoto(file) {
  const src = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const ratio = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * ratio);
    canvas.height = Math.round(image.naturalHeight * ratio);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const result = window.jsQR(pixels.data, canvas.width, canvas.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (!result) throw new Error('No readable QR in this photo. Try a closer, brighter view.');
    await selectMachine(machineFromQR(result.data, config.machines, portalOrigin()));
  } finally {
    URL.revokeObjectURL(src);
  }
}
async function initialize() {
  try {
    config = await api('/api/config');
    try {
      db = await openDatabase();
    } catch {}
    if (db) await clearDeletedLocalEvidence();
    $('connection').textContent = 'FIELD ASSISTANT';
    $('machineCards').innerHTML = config.machines
      .map((machine) => {
        const assetId = machine.assetId || machine.id,
          profile = machineProfile(machine),
          fleet = Boolean(FLEET_PROFILES[machine.id]);
        return `
          <button class="machine-card machine-card--${escape(profile.theme)}" data-machine="${escape(machine.id)}">
            <span class="machine-card-mark">${escape(profile.mark)}</span>
            <div class="machine-card-copy">
              <strong>${escape(machine.name)}</strong>
              <span>${escape(fleet ? machine.site : machine.type)}<br>Asset ${escape(assetId)} · ${machine.items.length} exact fields${fleet ? ' · continuous capture' : ''}</span>
            </div>
            <span class="machine-card-arrow" aria-hidden="true">→</span>
          </button>`;
      })
      .join('');
    $('machineCards').onclick = (e) => {
      const button = e.target.closest('[data-machine]');
      if (button) selectMachine(button.dataset.machine).catch((error) => showError(error.message));
    };
    initializeVoice();
    camera = new Camera({
      dialog: $('cameraDialog'),
      video: $('cameraVideo'),
      status: $('cameraStatus'),
      snap: $('snapPhoto'),
      close: $('closeCamera'),
      onPhoto: addPhoto,
      onQR: (text) => {
        const id = machineFromQR(text, config.machines, portalOrigin());
        selectMachine(id).catch((error) => showError(error.message));
      },
    });
    initializeWalkthrough();
    $('portalAddress').value = portalOrigin();
    $('makeQR').onclick = generateLabels;
    $('scanQR').onclick = () => {
      showError('');
      camera.open('qr');
    };
    $('scanQRFile').onclick = () => $('qrFile').click();
    $('qrFile').onchange = async () => {
      try {
        const file = $('qrFile').files[0];
        if (file) await scanPhoto(file);
      } catch (error) {
        showError(error.message);
      } finally {
        $('qrFile').value = '';
      }
    };
    $('record').onclick = startLineRecording;
    $('lineCameraStop').onclick = stopLineCamera;
    $('quickRecord').onclick = () => {
      voice.stop();
      walk.stop();
    };
    $('quickPhoto').onclick = () =>
      openPhotoFor(walk?.recording || walk?.working ? $('walkPhotoItem').value : item().id);
    $('readAloud').onclick = readAloud;
    $('autoRead').onchange = () => {
      session.autoRead = $('autoRead').checked;
      scheduleSave();
    };
    $('uploadAudio').onclick = () => $('audioInput').click();
    $('audioInput').onchange = async () => {
      const file = $('audioInput').files[0];
      if (file) {
        showError('');
        await voice.upload(file);
        $('audioInput').value = '';
      }
    };
    $('audioTranscriptReview').onclick = async (event) => {
      const button = event.target.closest('[data-audio-action]');
      if (!button || locked()) return;
      const card = button.closest('[data-audio-clip]');
      const clips = entry().audioClips || [];
      const index = Number(card?.dataset.audioClip);
      const clip = Number.isInteger(index) ? clips[index] : null;
      if (!clip) return;

      if (button.dataset.audioAction === 'retry') {
        await voice.retry(clip);
        return;
      }
      if (button.dataset.audioAction === 'save') {
        try {
          const result = editTranscript(
            entry(),
            clip,
            card.querySelector('.audio-transcript-editor').value,
          );
          if (!result.changed) return;
          if (result.applied) $('description').value = entry().claim;
          changed();
          renderAudio();
          if (!result.applied) showError(clip.reviewReason);
        } catch (error) {
          showError(error.message);
        }
        return;
      }
      if (button.dataset.audioAction === 'delete') {
        if (
          !window.confirm(
            'Delete this audio recording? Any transcript already copied into the observation will remain.',
          )
        )
          return;
        clips.splice(index, 1);
        changed();
        renderAudio();
      }
    };
    $('reviewAudio').onclick = () => {
      if (locked()) return;
      for (const c of entry().audioClips || [])
        if (clipNeedsReview(c)) {
          c.reviewed = true;
          c.reviewedAt = new Date().toISOString();
        }
      changed();
      renderAudio();
    };
    $('description').oninput = () => {
      entry().claim = $('description').value;
      entry().evidenceDisposition = entry().reportedIssue ? 'sr' : 'draft';
      entry().speechDisposition = entry().evidenceDisposition;
      changed();
    };
    $('operatorIssue').onchange = () => {
      entry().reportedIssue = $('operatorIssue').checked;
      entry().outcome = entry().reportedIssue ? 'fault' : 'observed';
      entry().evidenceDisposition = entry().reportedIssue ? 'sr' : 'draft';
      entry().speechDisposition = entry().evidenceDisposition;
      entry().speechReportedIssue = entry().reportedIssue;
      if (entry().reportedIssue) entry().severity ||= 'moderate';
      $('fieldOutcome').value = entry().outcome;
      $('faultFields').classList.toggle('hidden', !entry().reportedIssue);
      changed();
    };
    $('result').onclick = (event) => {
      const button = event.target.closest('[data-conflict-resolution]');
      if (!button) return;
      resolveEvidenceConflict(button.dataset.conflictResolution);
    };
    $('fieldOutcome').onchange = () => {
      entry().outcome = $('fieldOutcome').value;
      entry().reportedIssue = entry().outcome === 'fault';
      entry().evidenceDisposition = entry().reportedIssue
        ? 'sr'
        : entry().outcome === 'unknown'
          ? 'unknown'
          : entry().outcome === 'recorded'
            ? 'recorded'
            : 'draft';
      entry().speechDisposition = entry().evidenceDisposition;
      entry().speechReportedIssue = entry().reportedIssue;
      if (entry().reportedIssue) entry().severity ||= 'moderate';
      $('operatorIssue').checked = entry().reportedIssue;
      $('faultFields').classList.toggle('hidden', !entry().reportedIssue);
      changed();
    };
    $('faultSeverity').onchange = () => {
      entry().severity = $('faultSeverity').value;
      entry().speechSeverity = entry().severity;
      $('faultFields').dataset.severity = entry().severity;
      changed();
    };
    $('faultLocation').oninput = () => {
      entry().faultLocation = $('faultLocation').value;
      changed();
    };
    $('takePhoto').onclick = () => {
      showError('');
      openPhotoFor(item().id);
    };
    $('choosePhoto').onclick = () => {
      captureItemId = item().id;
      $('photoInput').click();
    };
    $('photoInput').onchange = async () => {
      try {
        const file = $('photoInput').files[0];
        if (file) await addPhoto(file);
      } catch (error) {
        showError(error.message);
      } finally {
        $('photoInput').value = '';
      }
    };
    $('inlineCamera').onclick = () => {
      showError('');
      openPhotoFor(item().id);
    };
    $('cameraStopVoice').onclick = () => {
      voice.stop();
      walk.stop();
      stopLineCamera();
    };
    $('phaseNav').onclick = (e) => {
      const button = e.target.closest('[data-section]');
      if (button && !locked())
        navigate(machine.items.findIndex((i) => i.section === button.dataset.section));
    };
    $('exportPrevious').onclick = () => {
      if (previousDraft)
        downloadJSON(previousDraft, `previous-inspection-${previousDraft.id}.json`);
    };
    for (const id of ['fluidLevel', 'fluidAdded', 'fluidUnit'])
      $(id).oninput = () => {
        entry().fluid = {
          level: $('fluidLevel').value,
          added: $('fluidAdded').value === '' ? null : Number($('fluidAdded').value),
          unit: $('fluidUnit').value,
        };
        changed();
      };
    $('photoGallery').onclick = (e) => {
      const button = e.target.closest('[data-remove]');
      if (!button || busy || photoBusy) return;
      const current = entry();
      current.photos = photosFor(current).filter((_, i) => i !== Number(button.dataset.remove));
      delete current.image;
      changed();
      renderPhotos();
    };
    $('overviewButton').onclick = () => {
      renderChecklist();
      $('overviewDialog').showModal();
    };
    $('closeOverview').onclick = () => $('overviewDialog').close();
    $('checklist').onclick = (e) => {
      const button = e.target.closest('[data-index]');
      if (button) {
        $('overviewDialog').close();
        navigate(Number(button.dataset.index));
      }
    };
    $('previous').onclick = () => navigate(session.activeIndex - 1);
    $('skipNext').onclick = () => {
      if (session.activeIndex === machine.items.length - 1) showReport();
      else navigate(session.activeIndex + 1);
    };
    $('reportButton').onclick = showReport;
    $('backToCapture').onclick = () => {
      if (locked()) return;
      stopSpeaking();
      $('inspection').classList.remove('bike-review-mode');
      $('backToCapture').classList.add('hidden');
      $('walkRecord').focus({ preventScroll: true });
      window.scrollTo({ top: 0 });
    };
    $('exportDraft').onclick = () =>
      downloadJSON(
        { ...session, exportedAt: new Date().toISOString() },
        `inspection-draft-${session.id}.json`,
      );
    $('homeButton').onclick = async () => {
      await persist();
      showLanding();
    };
    document.querySelector('.brand').onclick = async (event) => {
      event.preventDefault();
      if (locked()) {
        showError('Finish recording or processing this item before switching machines.');
        return;
      }
      await persist();
      showLanding();
    };
    $('verify').onclick = async () => {
      if (
        locked() ||
        item().type === 'functional' ||
        !readyToConfirm(entry(), item()) ||
        !photosFor(entry()).length
      )
        return;
      showError('');
      busy = true;
      $('result').classList.add('hidden');
      $('visionFailure').textContent = '';
      $('visionFailure').classList.add('hidden');
      $('visionLoading').classList.remove('hidden');
      $('visionElapsed').textContent = 'This can take a few moments.';
      $('reviewCard').setAttribute('aria-busy', 'true');
      updateButtons();
      renderChecklist();
      renderPhotos();
      $('visionLoading').scrollIntoView({
        block: 'center',
        behavior: 'smooth',
      });
      const target = entry(),
        photos = photosFor(target),
        binding = { machineId: machine.id, itemId: item().id };
      const started = Date.now();
      let completed = 0;
      let canResume = false;
      const timer = setInterval(() => {
        $('visionElapsed').textContent =
          `${Math.floor((Date.now() - started) / 1000)} seconds elapsed · Keep this page open`;
      }, 1000);
      try {
        let hashes = [];
        try {
          hashes = await Promise.all(photos.map((photo) => imageSha256(photo.image)));
        } catch {
          // Photo review still works on browsers without Web Crypto; only resuming is disabled.
        }
        canResume = hashes.length === photos.length;
        const resumeAt = canResume ? reviewResumeIndex(target, hashes, binding.itemId) : 0;
        const results = resumeAt ? target.photoResults.slice(0, resumeAt) : [];
        completed = resumeAt;
        target.aiReviewClaim = target.claim;
        target.photoResults = results;
        if (resumeAt)
          $('visionLoadingText').textContent =
            `Resuming review · ${resumeAt} of ${photos.length} photos already interpreted`;
        for (let index = resumeAt; index < photos.length; index++) {
          $('visionLoadingText').textContent =
            `Uploading and interpreting photo ${index + 1} of ${photos.length}…`;
          const reviewed = await api('/api/verify', {
            ...binding,
            claim: target.claim,
            image: photos[index].image,
          });
          reviewed.frameId = photos[index].id;
          results.push(reviewed);
          completed = results.length;
          target.photoResults = results.slice();
          await persist();
        }
        target.result = combineChecks(results);
        applyEvidenceDecision(target, item());
        target.confirmed = false;
        renderResult();
        await persist();
        $('result').scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch (error) {
        const retained = completed
          ? canResume
            ? ` ${completed} of ${photos.length} photo checks are retained; retry will resume with the next photo.`
            : ` ${completed} of ${photos.length} photo checks are retained; this browser may need to recheck them on retry.`
          : '';
        const message = `${error.message} Your text and photos remain in this inspection.${retained} Retry AI review, or continue with manual review.`;
        $('visionFailure').textContent = message;
        $('visionFailure').classList.remove('hidden');
        await persist();
        $('visionFailure').scrollIntoView({
          block: 'center',
          behavior: 'smooth',
        });
      } finally {
        clearInterval(timer);
        $('visionLoading').classList.add('hidden');
        $('reviewCard').removeAttribute('aria-busy');
        busy = false;
        updateButtons();
        renderChecklist();
        renderPhotos();
      }
    };
    $('skipAI').onclick = () => {
      if (locked() || nextInspectionStep(entry(), item(), config.aiConfigured).kind !== 'ai')
        return;
      entry().aiReviewSkipped = true;
      entry().aiReviewSkippedAt = new Date().toISOString();
      delete session.computedReport;
      updateButtons();
      scheduleSave();
      $('confirmHint').scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    $('saveNext').onclick = async () => {
      if (locked()) return;
      const nextStep = nextInspectionStep(entry(), item(), config.aiConfigured);
      if (nextStep.kind !== 'save') {
        const destination = {
          text: 'description',
          audio: 'audioEvidence',
          outcome: 'fieldOutcome',
          fluid: 'fluidFields',
          photo: 'photoCard',
          ai: 'verify',
          conflict: 'reviewCard',
        }[nextStep.kind];
        if (nextStep.kind === 'ai') $('verify').click();
        else {
          if (nextStep.kind === 'audio') $('audioEvidence').open = true;
          $(destination).scrollIntoView({
            block: 'center',
            behavior: 'smooth',
          });
          if (nextStep.kind === 'text' || nextStep.kind === 'outcome') $(destination).focus();
        }
        return;
      }
      if (!readyToConfirm(entry(), item())) return;
      busy = true;
      updateButtons();
      try {
        if (!entry().confirmed) {
          entry().confirmed = true;
          entry().confirmedAt = new Date().toISOString();
          entry().confirmedBy ||= 'operator';
        }
        await persist();
        const next = machine.items.findIndex(
          (i, index) =>
            index > session.activeIndex &&
            i.required !== false &&
            !session.entries[i.id]?.confirmed,
        );
        busy = false;
        if (next < 0) showReport();
        else navigate(next);
      } finally {
        busy = false;
        updateButtons();
        renderChecklist();
      }
    };
    $('deleteInspection').onclick = deleteAndStartFresh;
    $('newInspection').onclick = async () => {
      if (locked()) return;
      if (
        !window.confirm(
          'Start another inspection? This replaces the draft on this phone. Export your current report first if server sync is pending. Saved server records are retained.',
        )
      )
        return;
      await persist();
      stopSpeaking();
      session = blankSession(machine.id);
      renderItem();
      walk.refresh();
      await persist();
    };
    window.addEventListener('online', () => {
      if (session) {
        persist();
        walk?.retryPendingVideos();
      }
      $('connection').textContent = 'FIELD ASSISTANT';
    });
    window.addEventListener('offline', () => {
      $('connection').textContent = 'OFFLINE · DRAFT RETAINED';
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        camera.stop();
        stopLineCamera();
        stopSpeaking();
        if (listening) voice.stop();
        if (session) {
          walk?.stop();
          persist();
        }
      }
    });
    const pathId = location.pathname.startsWith('/inspect/')
      ? decodeURIComponent(location.pathname.slice(9))
      : null;
    const requested = pathId || new URLSearchParams(location.search).get('machine');
    if (requested) await selectMachine(requested);
    else showLanding();
  } catch (error) {
    $('connection').textContent = 'Unable to connect';
    showError(error.message);
  }
}
initialize();
