import { VoiceCapture } from './voice.js';
import { checklistPresentation } from './checklist-presentation.js';
import { machineProfile, routeCoverage } from './fleet-profile.js';
import { activeStage, InspectionGuide } from './inspection-guide.js';
import { readVideo, removeVideo, retainVideo, uploadVideo, videoUrl } from './video-evidence.js';
import {
  narrationNearFrame,
  bikeReviewCounts,
  finalAudioSources,
  audioCoversVideo,
  speechSources,
  highlightedTranscript,
  captureDiagnostics,
  exposureWarning,
  focusWarning,
  wordsForStatement,
} from './bike-review.js';
import {
  appendTranscript,
  combineChecks,
  combineEvidenceAssessment,
  invalidate,
  photosFor,
  clipNeedsReview,
  noteNeedsMapping,
} from './flow.js';
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
function matchedWords(source, quote) {
  return wordsForStatement(source, quote);
}
function applyEvidenceDecision(entry, item) {
  const decision = combineEvidenceAssessment(item, entry);
  entry.evidenceDisposition = decision.status;
  entry.evidenceConflict = decision.conflict;
  entry.evidenceDecisionReason = decision.reason;
  entry.reportedIssue = decision.status === 'sr';
  entry.outcome =
    decision.status === 'sr' ? 'fault' : decision.status === 'unknown' ? 'unknown' : 'observed';
  if (decision.severity) entry.severity = decision.severity;
  else if (!entry.reportedIssue) delete entry.severity;
  return decision;
}
export function applyObservation(session, observation, batchId) {
  if (!observation.itemId || observation.applied || observation.dismissed) return false;
  const e = (session.entries[observation.itemId] ||= {
    claim: '',
    photos: [],
    audioClips: [],
  });
  const ref = `${batchId}:${observation.id}`;
  if ((e.dictationRefs || []).includes(ref)) {
    observation.applied = true;
    return false;
  }
  const combined = [e.claim?.trim(), observation.text].filter(Boolean).join('\n');
  if (combined.length > 4000) {
    observation.applyError = 'This field is full. Edit its existing text before adding more.';
    return false;
  }
  e.claim = combined;
  e.dictationRefs = [...(e.dictationRefs || []), ref];
  e.mappedEvidence = [
    ...(e.mappedEvidence || []),
    {
      ref,
      text: observation.text,
      disposition: observation.disposition || (observation.reportedIssue ? 'sr' : 'draft'),
      confidence: observation.confidence || 0,
      source: 'voice',
      audioSourceId: observation.audioSourceId,
      audioSourceType: observation.audioSourceType,
      audioCapturedAt: observation.audioCapturedAt,
      words: Array.isArray(observation.words) ? observation.words : [],
      mappedAt: new Date().toISOString(),
    },
  ];
  // New negative/uncertain evidence cannot clear an earlier concern automatically.
  if (observation.reportedIssue) {
    e.reportedIssue = true;
    e.outcome = 'fault';
    e.evidenceDisposition = 'sr';
    const rank = { minor: 1, moderate: 2, major: 3, critical: 4 };
    if ((rank[observation.severity] || 2) > (rank[e.severity] || 0))
      e.severity = observation.severity || 'moderate';
  } else if (!e.reportedIssue) {
    e.outcome = observation.outcome;
    e.evidenceDisposition =
      observation.disposition || (observation.outcome === 'unknown' ? 'unknown' : 'draft');
  }
  e.speechDisposition = e.reportedIssue
    ? 'sr'
    : observation.disposition || e.evidenceDisposition || 'draft';
  e.speechSeverity = e.severity || observation.severity || '';
  e.speechReportedIssue = Boolean(e.reportedIssue);
  e.mappingRequiresReview = Boolean(e.mappingRequiresReview || observation.requiresReview);
  e.mappingConfidence = Math.max(e.mappingConfidence || 0, observation.confidence || 0);
  if (observation.location) e.faultLocation = observation.location;
  if (observation.fluid) e.fluid = { unit: 'gal', added: null, ...e.fluid, ...observation.fluid };
  invalidate(e);
  observation.applied = true;
  observation.appliedAt = new Date().toISOString();
  return true;
}

function confirmationDisposition(item, entry) {
  if (
    !entry?.claim?.trim() ||
    entry.confirmed ||
    entry.mappingRequiresReview ||
    entry.outcome === 'unknown' ||
    combineEvidenceAssessment(item, entry).conflict ||
    (entry.audioClips || []).some(clipNeedsReview) ||
    (item.photoRequired === true && !photosFor(entry).length)
  )
    return null;
  const disposition =
    entry.reportedIssue || entry.outcome === 'fault' ? 'sr' : entry.evidenceDisposition;
  return ['ok', 'sr', 'recorded'].includes(disposition) ? disposition : null;
}

export function confirmReviewedEntries(machine, session) {
  const result = { confirmed: 0, ok: 0, sr: 0, recorded: 0, skipped: 0 };
  const now = new Date().toISOString();
  for (const item of machine.items || []) {
    const entry = session.entries?.[item.id];
    const disposition = confirmationDisposition(item, entry);
    if (!disposition) {
      if (entry?.claim?.trim() && !entry.confirmed) result.skipped += 1;
      continue;
    }
    entry.confirmed = true;
    entry.confirmedAt = now;
    entry.confirmedBy ||= 'operator';
    entry.confirmationSource = 'operator-reviewed-continuous-evidence';
    entry.evidenceDisposition = disposition;
    result.confirmed += 1;
    result[disposition] += 1;
  }
  delete session.computedReport;
  return result;
}
export function applyVideoSnapshot(session, snapshot, itemId) {
  if (!snapshot || !itemId || snapshot.appliedItemId) return false;
  const e = (session.entries[itemId] ||= {
      claim: '',
      photos: [],
      audioClips: [],
    }),
    photos = photosFor(e);
  e.photos = [
    ...photos,
    {
      image: snapshot.image,
      frameId: snapshot.id,
      capturedAt: snapshot.capturedAt,
      photoInfo: 'Video timeline frame',
      videoElapsedSeconds: snapshot.elapsedSeconds,
    },
  ];
  delete e.image;
  invalidate(e);
  snapshot.appliedItemId = itemId;
  snapshot.appliedAt = new Date().toISOString();
  snapshot.applyError = '';
  return true;
}
export function invalidateContinuousReview(session) {
  const w = session.walkthrough;
  w.textEdited = true;
  w.operatorTranscript = true;
  w.reviewRequested = false;
  delete w.reviewSummary;
  delete session.computedReport;
  return w;
}
export function cameraStoppedMessage(w, finalizing, continuous) {
  const videos = w.videos || [];
  if (finalizing) return 'Camera off · finishing the last video segment.';
  if (continuous && videos.length) {
    return videos.every((video) => video.uploaded)
      ? 'Camera off · all video segments saved on server.'
      : 'Camera off · some video segments need upload. Retry or download them below.';
  }
  if ((w.videoSnapshots || []).length)
    return 'Camera off · saved snapshots remain in the timeline.';
  return 'Camera ready to start.';
}
export class Walkthrough {
  constructor(options) {
    this.o = options;
    this.recording = false;
    this.sessionRecording = false;
    this.autoVoiceRestart = false;
    this.working = false;
    this.routing = false;
    this.externalLocked = false;
    this.captureToken = 0;
    this.videoStream = null;
    this.videoTimer = null;
    this.videoStartedAt = 0;
    this.videoRecorder = null;
    this.videoRotateTimer = null;
    this.pendingBlobs = new Map();
    this.uploadingVideos = new Set();
    this.finalizingVideo = false;
    this.bikeReviewBusy = false;
    this.bikeReviewScheduled = false;
    this.wakeLock = null;
    this.snapshotBusy = false;
    this.cameraStarting = false;
    this.epoch = 0;
    this.batchId = '';
    this.requestNo = 0;
    this.mount();
  }
  state() {
    const s = this.o.context().session,
      w = (s.walkthrough ||= {
        text: '',
        observations: [],
        audioClips: [],
        videoSnapshots: [],
        batchId: crypto.randomUUID(),
      });
    w.videoSnapshots ||= [];
    w.videos ||= [];
    return w;
  }
  isBike() {
    const machine = this.o.context().machine;
    return machine?.captureMode === 'continuous' || machine?.id === 'motorcycle-demo';
  }
  vehicleNoun() {
    return this.o.context().machine?.vehicleKind || this.o.context().machine?.type || 'vehicle';
  }
  mount() {
    document.getElementById('walkthrough').innerHTML = `
        <div class="workspace-capture">
        <header class="capture-heading">
          <span class="eyebrow">CAMERA AND VOICE</span>
          <h2 id="walkTitle">Continuous walkaround</h2>
        </header>
        <p id="walkIntro" class="small muted">
          Start voice + camera together. Keep the camera on the part you are describing and name the
          section/check as you move: “Front tire has a cut. Engine oil is low.”
        </p>
        <section id="walkGuide" class="walk-part-guide inspection-guide" hidden aria-label="Loader capture stages"></section>
        <label for="walkSection">Section context</label>
        <select id="walkSection"></select>
        <div id="walkPartGuide" class="walk-part-guide hidden">
          <div class="eyebrow">CURRENT PART · CAMERA STAYS ON</div>
          <strong id="walkPartTitle"></strong>
          <p id="walkPartPrompt" class="small"></p>
          <div class="voice-camera-row">
            <button id="walkNextPart" class="button secondary">Next part →</button>
            <button id="walkReviewFields" class="button secondary">Review captured checks</button>
          </div>
        </div>
        <div class="capture-viewfinder">
          <div class="capture-idle">
            <span class="viewfinder-mark" aria-hidden="true"></span>
            <strong>Camera preview</strong>
            <span>Start recording to open the camera and microphone.</span>
          </div>
          <div id="walkVideoStage" class="walk-video-stage hidden">
            <video id="walkVideo" class="walk-video" autoplay muted playsinline aria-label="Live inspection camera preview"></video>
            <span id="walkCaptureBadge" class="walk-capture-badge">Camera ready</span>
          </div>
        </div>
        <div class="voice-camera-row capture-controls">
          <button id="walkRecord" class="button record-button">Start voice + camera</button>
          <button id="walkPhoto" class="button secondary">Take snapshot</button>
        </div>
        <div class="walk-video-tools">
          <button id="walkCameraStop" class="text-button hidden">Stop camera</button>
          <span id="walkCaptureStatus" class="small muted" role="status"></span>
        </div>
        <details class="capture-settings"><summary>Microphone settings</summary>
          <label for="walkMicMode">Microphone processing</label>
          <select id="walkMicMode"><option value="processed">Browser noise reduction</option><option value="raw">Unprocessed microphone (compare in testing)</option></select>
          <p class="small muted">Dictation language is English.</p>
          <p class="small muted">Connect a headset before starting. Compare both processing modes before choosing a default.</p>
        </details>
        <p id="walkQuality" class="small" role="status"></p>
        <p id="walkStatus" class="small" role="status">The transcript appears here as you speak.</p>
        <progress id="walkMeter" max="1" value="0" aria-label="Inspection microphone level"></progress>
        <label for="walkText" id="walkTextLabel">Inspection transcript</label>
        <textarea
          id="walkText"
          rows="4"
          maxlength="12000"
          placeholder="Your dictation appears here. You can also type or correct observations."
        ></textarea>
        <div id="walkDictationTools" class="walk-tools">
          <button id="walkMap" class="text-button">Fill fields from text</button>
          <button id="walkNew" class="text-button">New voice note</button>
          <button id="walkUpload" class="text-button">Attach recording</button>
          <input
            id="walkAudioFile"
            type="file"
            accept=".wav,.webm,.ogg,.mp3,.m4a,.mp4"
            class="sr-only"
          />
        </div>
        <section id="walkBikeReview" class="bike-review-panel hidden" aria-label="Evidence review">
          <div id="walkPipeline" class="model-pipeline" aria-label="AI processing stages">
            <span data-stage="audio">1 · Audio transcript</span>
            <span data-stage="mapping">2 · Checklist mapping</span>
            <span data-stage="vision">3 · Visual defects</span>
            <span data-stage="validation">4 · Evidence cross-check</span>
            <span data-stage="checklist">5 · Checklist draft</span>
            <span data-stage="summary">6 · Summary + score</span>
          </div>
          <button id="walkAcceptTranscript" class="button secondary full hidden">I checked the transcript · continue review</button>
          <div id="walkSpeechReview" class="small" role="status"></div>
          <button id="walkAnalyze" class="button primary full">Review recording and images with AI</button>
          <p id="walkReviewProgress" class="small" role="status">After recording, speech and stills will be interpreted here.</p>
          <button id="walkConfirmMapped" class="button primary full">Confirm reviewed OK &amp; SR results</button>
        </section>
        </div>
        <div class="workspace-record">
        <section id="walkLiveSummary" class="live-inspection-summary hidden" aria-label="Inspection progress">
          <div class="live-summary-heading">
            <div>
              <h2>Inspection record</h2>
              <p id="walkLiveTitle" class="small muted">Waiting for capture</p>
            </div>
            <span id="walkLiveState" class="live-state">READY</span>
          </div>
          <div class="live-summary-metrics">
            <div><strong id="walkPhotoMetric">0</strong><span>photos</span></div>
            <div><strong id="walkMappedMetric">0</strong><span>checks filled</span></div>
            <div><strong id="walkOkMetric">0</strong><span>OK stated</span></div>
            <div><strong id="walkFaultMetric">0</strong><span>concerns</span></div>
            <div><strong id="walkCoverageMetric">0%</strong><span>reviewed</span></div>
          </div>
          <div id="walkLatestFinding" class="latest-finding"></div>
        </section>
        <div id="walkRecordViews" class="workspace-views hidden" role="group" aria-label="Inspection record views">
          <button type="button" data-record-view="checklist" aria-pressed="true" aria-controls="walkDraft">Checklist</button>
          <button type="button" data-record-view="coverage" aria-pressed="false" aria-controls="walkMachineRoute">Coverage</button>
          <button type="button" data-record-view="evidence" aria-pressed="false" aria-controls="walkEvidence">Evidence</button>
        </div>
        <button id="walkReport" class="button secondary full hidden">Open summary and faults</button>
        <section id="walkDraft" class="automatic-draft hidden">
          <div id="walkChecklistTools" class="checklist-toolbar">
            <div><h3>Machine checklist</h3><p id="walkChecklistSummary" class="small muted"></p></div>
            <label for="walkChecklistFilter">Show
              <select id="walkChecklistFilter">
                <option value="all">All checks</option>
                <option value="attention">Needs attention</option>
                <option value="uninspected">Not started</option>
              </select>
            </label>
          </div>
          <div class="checklist-legend"><span><mark>Safety item</mark></span><span>🎙 Voice</span><span>📷 Photo</span><span>✦ AI review</span><span><b>SR</b> Service required</span></div>
          <div class="walk-checklist-details">
            <div id="walkChecklistSheet" class="walk-checklist-sheet"></div>
          </div>
          <details id="walkMappedDetails" class="mapped-details hidden">
            <summary>Mapped voice statements</summary>
            <div id="walkResults" aria-live="polite"></div>
          </details>
        </section>
        <section id="walkMachineRoute" class="walk-machine-route hidden" aria-label="Machine-specific inspection coverage">
          <div class="walk-route-heading">
            <div><h3>Walkaround coverage</h3><p id="walkRouteName" class="small muted"></p></div>
          </div>
          <div id="walkRouteRows"></div>
        </section>
        <details id="walkEvidence" open>
          <summary>Photos, video and mapped evidence</summary>
        <div class="video-timeline">
          <h3>Timestamped camera frames</h3>
          <p id="walkTimelineHint" class="small muted">A still is captured every 10 seconds. Review its assignment before using it as evidence.</p>
          <div id="walkSnapshots"></div>
        </div>
        <h3 id="walkVideoTitle" class="hidden">Full inspection video</h3>
        <p id="walkVideoHint" class="small muted hidden">The camera remains open as you move between parts. Consecutive video segments, including microphone audio, are saved on this phone and uploaded to the Python server. Keep this page open until all segments say Saved on server.</p>
        <div id="walkVideos"></div>
        <div id="walkPhotoTarget">
          <label for="walkPhotoItem" id="walkPhotoItemLabel">Photo belongs to</label>
          <select id="walkPhotoItem"></select>
        </div>
        <details>
          <summary>Original inspection recordings</summary>
          <div id="walkRecordings"></div>
        </details>
        </details>
        </div>`;
    this.el = (id) => document.getElementById(id);
    this.voice = new VoiceCapture({
      getBinding: () => {
        const { machine, session } = this.o.context();
        return {
          machineId: machine.id,
          itemId: machine.items[0].id,
          inspectionId: session.id,
          batchId: this.state().batchId,
          wholeInspection: true,
          language: 'en',
          guidedStageId: session.guided?.stageId,
        };
      },
      getAudioConstraints: () => this.audioConstraints(),
      getText: () => this.state().text,
      canAddClip: () => this.state().audioClips.length < (this.isBike() ? 120 : 24),
      stopReadAloud: () => this.o.stopReadAloud(),
      onBusy: (value) => {
        this.working = value;
        this.sync();
        if (!value) this.maybeBikeReview();
        if (!value && this.sessionRecording && this.autoVoiceRestart && !this.recording) {
          this.autoVoiceRestart = false;
          setTimeout(() => {
            if (this.sessionRecording && this.videoStream?.active)
              this.voice.start('browser', this.videoStream);
          }, 0);
        }
      },
      onAutoStop: () => {
        if (this.sessionRecording) this.autoVoiceRestart = true;
      },
      onRecording: (value) => {
        this.recording = value;
        this.sync();
      },
      onLevel: (value) => (this.el('walkMeter').value = value),
      onQuality: (quality) => {
        const now = Date.now();
        if (now - (this.qualityUpdateAt || 0) < 1000) return;
        this.qualityUpdateAt = now;
        this.el('walkQuality').textContent =
          quality.clipping > 0.01
            ? 'Microphone is clipping — move it away from loud sound.'
            : quality.rms < 0.003
              ? 'Low input level — speak closer to the microphone.'
              : 'Microphone signal detected · live words are drafts.';
      },
      onStatus: (message) => (this.el('walkStatus').textContent = message),
      onError: (message) => this.o.error(message),
      onEvidenceUpdated: () => {
        this.el('walkText').value = this.state().text;
        this.renderRecordings();
        this.o.save();
      },
      onPartial: (result, binding, base) => {
        if (!this.matches(binding)) return;
        this.liveDraftText = result.text;
        this.el('walkText').value = [base.trim(), `[Live draft] ${result.text}`]
          .filter(Boolean)
          .join('\n')
          .slice(-12000);
        this.o.cameraText(result.text);
        this.renderDashboard();
        this.previewSpeechMapping(result, binding);
      },
      onClip: (clip, binding) => {
        if (!this.matches(binding)) return;
        clip.id = crypto.randomUUID();
        clip.batchId = binding.batchId;
        if (binding.guidedStageId) clip.guidedStageId = binding.guidedStageId;
        this.state().audioClips.push(clip);
        this.renderRecordings();
        this.o.save();
      },
      onTranscript: (result, clip, binding) => this.receiveTranscript(result, clip, binding),
    });
    this.el('walkRecord').onclick = () => {
      const { machine, session } = this.o.context();
      if (
        machine.guidedPlan &&
        !session.guided?.identity &&
        !this.sessionRecording &&
        !this.recording
      ) {
        this.el('walkGuide').scrollIntoView({ block: 'nearest' });
        this.o.error(
          'Confirm operator name, designation and asset before starting the guided capture.',
        );
        return;
      }
      if (this.sessionRecording || this.recording) {
        if (this.isBike()) this.state().reviewRequested = true;
        this.stop();
        this.maybeBikeReview();
        return;
      }
      if (this.o.isLocked()) return;
      this.o.error('');
      this.startCapture();
    };
    this.el('walkCameraStop').onclick = () => {
      if (this.isBike()) this.state().reviewRequested = true;
      this.stop();
      this.maybeBikeReview();
    };
    this.el('walkMap').onclick = () => this.map(true);
    this.el('walkAnalyze').onclick = () => {
      this.state().reviewRequested = false;
      this.reviewBike();
    };
    this.el('walkReport').onclick = () => this.o.report();
    this.el('walkRecordViews').onclick = (event) => {
      const button = event.target.closest('[data-record-view]');
      if (button) this.showRecordView(button.dataset.recordView);
    };
    this.el('walkChecklistFilter').onchange = () => this.renderChecklistSheet();
    this.el('walkConfirmMapped').onclick = () => {
      if (this.controlsLocked() || this.state().speechNeedsReview) return;
      const { machine, session } = this.o.context();
      const result = confirmReviewedEntries(machine, session);
      this.state().confirmationSummary = {
        ...result,
        confirmedAt: new Date().toISOString(),
      };
      this.state().reviewSummary = {
        ...(this.state().reviewSummary || {}),
        confirmedResults: result.confirmed,
        confirmedOk: result.ok,
        confirmedSr: result.sr,
      };
      this.reviewProgress(
        result.confirmed
          ? `${result.confirmed} mapped result(s) confirmed: ${result.ok} OK, ${result.sr} SR, ${result.recorded} recorded. ${result.skipped} draft or uncertain result(s) still need review.`
          : 'No mapped results were ready to confirm. Review the transcript, assignments, and uncertain rows.',
      );
      this.o.changed();
    };
    this.el('walkAcceptTranscript').onclick = () => {
      if (this.controlsLocked()) return;
      this.state().transcriptApprovedText = this.state().text;
      for (const clip of this.state().audioClips) {
        if (clip.transcribed) {
          clip.reviewed = true;
          clip.reviewedAt = new Date().toISOString();
        }
      }
      this.o.save();
      this.reviewBike();
    };
    this.el('walkText').onfocus = () => {
      this.textBeforeEdit = this.state().text;
    };
    this.el('walkText').onblur = () => {
      const w = this.state();
      if (this.textBeforeEdit !== undefined && this.textBeforeEdit !== w.text) {
        (w.transcriptEdits ||= []).push({
          before: this.textBeforeEdit,
          after: w.text,
          editedAt: new Date().toISOString(),
        });
        this.o.save();
      }
    };
    this.el('walkText').oninput = () => {
      const session = this.o.context().session;
      this.state().text = this.el('walkText').value;
      if (this.isBike()) {
        invalidateContinuousReview(session);
        this.el('walkReviewProgress').textContent =
          'Transcript edited. Run AI review again to update the findings.';
      }
      ++this.requestNo;
      clearTimeout(this.routeTimer);
      this.el('walkResults').textContent =
        'Text edited. Fill fields to update suggestions; already applied fields are retained.';
      this.o.save();
      this.sync();
    };
    this.el('walkSection').onchange = () => {
      this.state().section = this.el('walkSection').value;
      ++this.requestNo;
      clearTimeout(this.routeTimer);
      this.el('walkStatus').textContent = 'Section changed. Fill fields to refresh mapping.';
      this.o.save();
    };
    this.el('walkPhoto').onclick = () =>
      this.isBike() && this.videoStream
        ? this.captureSnapshot(true)
        : this.o.photo(this.el('walkPhotoItem').value);
    this.el('walkPhotoItem').onchange = () => {
      this.state().activeItemId = this.el('walkPhotoItem').value;
      this.renderPartGuide();
      this.o.save();
    };
    this.el('walkNextPart').onclick = () => this.nextPart();
    this.el('walkReviewFields').onclick = () => this.o.toggleReview();
    this.el('walkVideos').onclick = async (event) => {
      const button = event.target.closest('[data-video-retry], [data-video-download]');
      if (!button) return;
      const id = button.dataset.videoRetry || button.dataset.videoDownload;
      if (button.dataset.videoRetry) await this.retryVideo(id);
      else await this.downloadVideo(id);
    };
    this.el('walkNew').onclick = () => this.newNote();
    this.el('walkUpload').onclick = () => this.el('walkAudioFile').click();
    this.el('walkAudioFile').onchange = async () => {
      const file = this.el('walkAudioFile').files[0];
      if (file && !this.o.isLocked()) await this.voice.upload(file);
      this.el('walkAudioFile').value = '';
    };
    this.el('walkResults').onchange = (event) => {
      if (this.controlsLocked()) return;
      const id = event.target.dataset.assign;
      if (!id) return;
      const p = this.state().observations.find((r) => r.id === id);
      p.itemId = event.target.value || null;
      const i = this.o.context().machine.items.find((i) => i.id === p.itemId);
      if (i) {
        p.section = i.section;
        p.title = i.title;
      }
      this.o.save();
    };
    this.el('walkResults').onclick = (event) => {
      if (this.controlsLocked()) return;
      const b = event.target.closest('button');
      if (!b) return;
      const p = this.state().observations.find(
        (r) => r.id === (b.dataset.apply || b.dataset.dismiss || b.dataset.open),
      );
      if (!p) return;
      if (b.dataset.open) {
        this.o.open(p.itemId);
        return;
      }
      if (b.dataset.dismiss) {
        p.dismissed = true;
        p.dismissedAt = new Date().toISOString();
      } else applyObservation(this.o.context().session, p, this.state().batchId);
      this.renderResults();
      this.o.changed();
    };
    this.el('walkChecklistSheet').onclick = (event) => {
      if (this.controlsLocked()) return;
      const button = event.target.closest('[data-checklist-open]');
      if (button) this.o.open(button.dataset.checklistOpen);
    };
    this.el('walkSnapshots').onchange = (event) => {
      if (this.controlsLocked()) return;
      const select = event.target.closest('[data-frame-field]');
      if (!select) return;
      const frame = this.state().videoSnapshots[Number(select.dataset.frameField)];
      if (frame) {
        frame.selectedItemId = select.value || null;
        this.renderSnapshots();
        this.o.save();
      }
    };
    this.el('walkSnapshots').onclick = (event) => {
      if (this.controlsLocked()) return;
      const button = event.target.closest('[data-attach-frame]');
      if (!button) return;
      const frame = this.state().videoSnapshots[Number(button.dataset.attachFrame)];
      if (!frame) return;
      if (
        !applyVideoSnapshot(
          this.o.context().session,
          frame,
          frame.selectedItemId || frame.suggestedItemId,
        )
      ) {
        this.o.error(frame.applyError || 'Choose a checklist field before attaching this frame.');
        this.renderSnapshots();
        return;
      }
      this.o.error('');
      this.renderSnapshots();
      this.o.changed();
    };
    this.el('walkRecordings').onclick = (event) => {
      if (this.controlsLocked()) return;
      const b = event.target.closest('button');
      if (!b) return;
      const w = this.state();
      if (b.dataset.retry !== undefined) this.voice.retry(w.audioClips[Number(b.dataset.retry)]);
      if (b.dataset.review !== undefined) {
        const c = w.audioClips[Number(b.dataset.review)];
        c.reviewed = true;
        c.reviewedAt = new Date().toISOString();
        this.renderRecordings();
        this.o.changed();
      }
    };
  }
  matches(binding) {
    return binding.inspectionId === this.o.context().session.id;
  }
  audioConstraints() {
    const processed = this.el('walkMicMode').value !== 'raw';
    return {
      echoCancellation: processed,
      noiseSuppression: processed,
      autoGainControl: processed,
    };
  }
  controlsLocked() {
    return (
      this.externalLocked ||
      this.bikeReviewBusy ||
      this.recording ||
      this.working ||
      this.routing ||
      this.cameraStarting ||
      this.finalizingVideo ||
      (this.uploadingVideos?.size || 0) > 0
    );
  }
  async receiveTranscript(result, clip, binding) {
    if (!this.matches(binding)) return;
    const w = this.state();
    if (clip.batchId !== w.batchId) {
      Object.assign(clip, result, {
        transcribed: true,
        transcriptApplied: false,
        reviewReason:
          'Recording belongs to an earlier note. Review its text and enter it in the correct fields.',
      });
    } else {
      const target = { claim: w.text };
      appendTranscript(target, clip, result, 12000);
      w.text = target.claim;
      this.el('walkText').value = target.claim;
      this.liveDraftText = '';
    }
    this.renderRecordings();
    this.o.save();
    if (clip.transcriptApplied && !this.isBike() && !clipNeedsReview(clip)) await this.map(true);
    else this.o.error(clip.reviewReason);
  }
  async previewSpeechMapping(result, binding) {
    const { session } = this.o.context();
    if (!session.guided || this.previewBusy) return;
    const segments = result.segments || [];
    // The trailing segment can still change as the live buffer grows.
    const earlierSpeech = segments.slice(0, -1).filter((segment) => !segment.requiresReview);
    const text = earlierSpeech
      .map((segment) => segment.text)
      .join(' ')
      .trim();
    const excerpt = text.slice(-1000);
    if (!excerpt || excerpt === this.previewText || Date.now() - (this.previewAt || 0) < 4000)
      return;
    this.previewAt = Date.now();
    this.previewText = excerpt;
    this.previewBusy = true;
    try {
      const response = await this.o.api('/api/route-observations', {
        machineId: binding.machineId,
        text: excerpt,
      });
      if (!this.matches(binding) || !this.recording || this.liveDraftText !== result.text) return;
      const named = [
        ...new Set(response.observations.filter((row) => row.itemId).map((row) => row.title)),
      ];
      if (named.length)
        this.el('walkQuality').textContent =
          `Provisional checklist matches · ${named.slice(-3).join(', ')}`;
    } catch {
      // Local preview is advisory. Recording and final evidence review continue.
    } finally {
      this.previewBusy = false;
    }
  }

  async addTimedFaultStills(observations) {
    const { machine, session } = this.o.context();
    const w = this.state();
    const attempted = new Set();
    for (const observation of observations) {
      const firstWord = observation.words?.[0]?.start;
      const lastWord = observation.words?.at(-1)?.end;
      if (
        !observation.itemId ||
        !observation.reportedIssue ||
        !Number.isFinite(firstWord) ||
        !Number.isFinite(lastWord)
      )
        continue;
      const time = Date.parse(observation.audioCapturedAt) + lastWord * 1000;
      if (
        !Number.isFinite(time) ||
        w.videoSnapshots.some(
          (frame) =>
            Math.abs(Date.parse(frame.capturedAt) - time) <= 1500 &&
            !frame.captureWarning &&
            (!frame.timedForItemId || frame.timedForItemId === observation.itemId),
        ) ||
        w.videoSnapshots.some(
          (frame) =>
            frame.timedForItemId === observation.itemId &&
            frame.timedQuote === observation.text &&
            Math.abs(Date.parse(frame.capturedAt) - time) <= 2500,
        )
      )
        continue;
      const video = w.videos.find((clip) => {
        const starts = Date.parse(clip.capturedAt);
        return clip.uploaded && time >= starts && time < starts + clip.durationSeconds * 1000;
      });
      if (!video) continue;
      const key = `${video.id}:${observation.itemId}`;
      if (attempted.has(key) || attempted.size >= 8) continue;
      attempted.add(key);
      try {
        const start = Date.parse(video.capturedAt);
        const still = await this.o.api('/api/video/timed-still', {
          inspectionId: session.id,
          recordingId: video.id,
          // Operators commonly finish pointing the camera just after naming a fault.
          seconds: Math.min((time - start) / 1000 + 0.65, video.durationSeconds),
        });
        if (!still.found) continue;
        const videoElapsed =
          video.elapsedSeconds ?? (start - Date.parse(w.videos[0].capturedAt)) / 1000;
        w.videoSnapshots.push({
          id: crypto.randomUUID(),
          machineId: machine.id,
          inspectionId: session.id,
          recordingId: video.id,
          image: still.image,
          elapsedSeconds: Math.max(0, Math.round(videoElapsed + still.seconds)),
          capturedAt: new Date(start + still.seconds * 1000).toISOString(),
          timedForItemId: observation.itemId,
          timedQuote: observation.text,
        });
        this.o.save();
      } catch {
        // Auto-stills supplement the original recording and operator’s photos.
      }
    }
  }
  newNote() {
    if (this.controlsLocked()) return false;
    const w = this.state();
    if (
      noteNeedsMapping(w) ||
      w.observations.some((p) => !p.applied && !p.dismissed) ||
      w.audioClips.some(clipNeedsReview)
    ) {
      this.o.error(
        'Fill the latest text, assign or dismiss remaining statements, and review pending recordings before starting a new note.',
      );
      return false;
    }
    if ((w.history || []).length >= 100) {
      this.o.error('This inspection has 100 notes. Continue editing the existing fields.');
      return false;
    }
    (w.history ||= []).push({
      batchId: w.batchId,
      text: w.text,
      mappedText: w.mappedText,
      mappedSection: w.mappedSection,
      section: w.section,
      observations: structuredClone(w.observations),
    });
    w.text = '';
    w.mappedText = '';
    w.observations = [];
    w.batchId = crypto.randomUUID();
    this.el('walkText').value = '';
    this.renderResults();
    this.o.save();
    return true;
  }
  sync() {
    this.o.lock(
      this.sessionRecording ||
        this.bikeReviewBusy ||
        this.recording ||
        this.working ||
        this.routing ||
        this.cameraStarting ||
        this.finalizingVideo ||
        (this.uploadingVideos?.size || 0) > 0,
    );
    this.updateControls();
  }
  updateControls() {
    const active = this.controlsLocked();
    const profile = machineProfile(this.o.context().machine);
    this.el('walkRecord').textContent = this.sessionRecording
      ? 'Stop & save video'
      : this.recording
        ? 'Stop & fill fields'
        : this.finalizingVideo || this.uploadingVideos?.size
          ? 'Saving video…'
          : this.working
            ? 'Finalizing…'
            : this.videoStream
              ? 'Resume dictation'
              : this.isBike()
                ? profile.startLabel
                : 'Start voice + camera';
    // Photo processing must never prevent stopping an active microphone.
    this.el('walkRecord').disabled = !this.sessionRecording && !this.recording && active;
    this.el('walkRecord').classList.toggle('recording', this.sessionRecording || this.recording);
    this.el('walkText').readOnly = active;
    for (const id of ['walkMap', 'walkNew', 'walkSection', 'walkUpload'])
      this.el(id).disabled = active;
    this.el('walkPhoto').disabled = this.o.photoBusy() || (this.isBike() && !this.videoStream);
    this.el('walkPhotoItem').disabled = this.o.photoBusy();
    this.el('walkMicMode').disabled = active;
    this.el('walkAcceptTranscript').disabled = active;
    if (this.isBike()) {
      const evidence = this.state();
      const hasEvidence =
        evidence.videos.length ||
        evidence.audioClips.length ||
        evidence.videoSnapshots.length ||
        evidence.text.trim();
      this.el('walkAnalyze').disabled = active || !hasEvidence;
      this.el('walkAnalyze').textContent = this.bikeReviewBusy
        ? 'Reviewing recording and images…'
        : this.state().textEdited
          ? 'Review updated transcript with AI'
          : this.state().reviewSummary
            ? 'Run AI review again'
            : profile.reviewLabel;
      this.el('walkReport').disabled = active;
      const { machine, session } = this.o.context();
      const confirmable = machine.items.filter((item) =>
        confirmationDisposition(item, session.entries?.[item.id]),
      ).length;
      this.el('walkConfirmMapped').disabled =
        active || !this.state().reviewSummary || this.state().speechNeedsReview || !confirmable;
      this.el('walkConfirmMapped').textContent = confirmable
        ? `Confirm ${confirmable} reviewed OK & SR result${confirmable === 1 ? '' : 's'}`
        : 'No checks ready to confirm';
    }
    this.renderResults();
    this.renderRecordings();
    this.renderSnapshots();
    this.renderVideos();
  }
  setExternalLocked(value) {
    this.externalLocked = value;
    this.updateControls();
  }
  refresh() {
    ++this.epoch;
    ++this.requestNo;
    clearTimeout(this.routeTimer);
    this.previewText = '';
    const { machine } = this.o.context(),
      profile = machineProfile(machine),
      w = this.state();
    this.guide ||= new InspectionGuide(
      this.el('walkGuide'),
      this.o.context,
      this.o.checkpoint,
      this.o.error,
    );
    this.guide.render();
    this.stopVideo(false);
    this.el('walkSection').innerHTML =
      '<option value="">Auto — say the section when needed</option>' +
      [...new Set(machine.items.map((i) => i.section))]
        .map((s) => `<option>${esc(s)}</option>`)
        .join('');
    this.el('walkSection').value = w.section || '';
    this.el('walkPhotoItem').innerHTML = machine.items
      .map((i) => `<option value="${esc(i.id)}">${esc(i.section)} · ${esc(i.title)}</option>`)
      .join('');
    this.el('walkPhotoItem').value =
      w.activeItemId && machine.items.some((i) => i.id === w.activeItemId)
        ? w.activeItemId
        : machine.items[0].id;
    w.activeItemId = this.el('walkPhotoItem').value;
    this.el('walkPartGuide').classList.add('hidden');
    this.el('walkPhotoTarget').classList.toggle('hidden', this.isBike());
    this.el('walkDictationTools').classList.toggle('hidden', this.isBike());
    this.el('walkBikeReview').classList.toggle('hidden', !this.isBike());
    this.el('walkReport').classList.toggle('hidden', !this.isBike());
    this.el('walkRecordViews').classList.toggle('hidden', !this.isBike());
    this.el('walkChecklistTools').classList.toggle('hidden', !this.isBike());
    this.el('walkChecklistFilter').value = 'all';
    this.showRecordView('checklist');
    this.el('walkEvidence').open = !this.isBike();
    this.el('walkVideoTitle').classList.toggle('hidden', !this.isBike());
    this.el('walkVideoHint').classList.toggle('hidden', !this.isBike());
    this.el('walkSection').classList.toggle('hidden', this.isBike());
    this.el('walkSection').previousElementSibling.classList.toggle('hidden', this.isBike());
    this.el('walkTitle').textContent = this.isBike() ? 'Continuous walkaround' : profile.walkTitle;
    this.el('walkChecklistSummary').textContent =
      `${machine.items.length} checks · ${profile.sourceLabel}`;
    this.el('walkIntro').textContent = this.isBike()
      ? profile.walkIntro
      : 'Start voice + camera together. Keep the camera on the part you are describing and name the section/check as you move.';
    this.el('walkTimelineHint').textContent = this.isBike()
      ? profile.timelineHint
      : 'A still is captured every 10 seconds. Review its assignment before using it as evidence.';
    this.el('walkPhotoItemLabel').textContent = this.isBike()
      ? 'Part currently in view'
      : 'Photo belongs to';
    this.el('walkVideos').after(this.el('walkPhotoTarget'));
    this.el('walkRecord').textContent = this.isBike() ? profile.startLabel : 'Start voice + camera';
    this.el('walkAnalyze').textContent = profile.reviewLabel;
    this.renderPartGuide();
    this.el('walkText').value = w.text;
    this.el('walkVideo').srcObject = null;
    this.el('walkVideoStage').classList.add('hidden');
    this.el('walkCameraStop').classList.add('hidden');
    this.renderResults();
    this.renderRecordings();
    this.renderSnapshots();
    this.renderVideos();
    if (this.isBike()) {
      this.pipelineStage(w.reviewSummary ? '' : 'pending');
      this.el('walkReviewProgress').textContent = w.reviewSummary
        ? `${w.reviewSummary.message || 'Review captured evidence in the report.'} ${w.reviewSummary.framesReviewed || 0} images processed · ${w.reviewSummary.mappedStatements || 0} statements filled.`
        : 'After you stop, the complete video audio and stills will be interpreted automatically.';
      this.el('walkAcceptTranscript').classList.toggle('hidden', !w.speechNeedsReview);
      this.el('walkSpeechReview').innerHTML = w.speechNeedsReview
        ? '<p>Listen to the original recordings, correct uncertain words, then confirm the transcript.</p>' +
          speechSources(w).map(highlightedTranscript).join('<br>')
        : '';
      this.updateControls();
    }
    if (this.isBike()) this.retryPendingVideos();
  }
  async retryPendingVideos() {
    if (!navigator.onLine || !this.o.context().session || this.bikeReviewBusy) return;
    const inspectionId = this.o.context().session.id;
    for (const video of this.state().videos.filter((video) => !video.uploaded)) {
      if (!navigator.onLine || this.o.context().session?.id !== inspectionId) return;
      await this.retryVideo(video.id);
    }
  }
  scheduleRoute() {
    clearTimeout(this.routeTimer);
    this.routeTimer = setTimeout(() => this.map(false), 250);
  }
  async map(apply) {
    clearTimeout(this.routeTimer);
    const w = this.state(),
      text = w.text,
      epoch = this.epoch,
      requestNo = ++this.requestNo;
    if (apply && (this.recording || this.routing || this.externalLocked)) return;
    if (apply && w.audioClips.some(clipNeedsReview)) {
      this.o.error(
        'Check the highlighted words and review pending recordings before filling fields.',
      );
      this.el('walkEvidence').open = true;
      return;
    }
    if (!text.trim()) return;
    if (apply) {
      this.routing = true;
      this.sync();
    }
    try {
      const result = await this.o.api('/api/interpret-narration', {
        machineId: this.o.context().machine.id,
        text,
        section: w.section || null,
      });
      if (epoch !== this.epoch || requestNo !== this.requestNo || text !== w.text) return;
      w.mappedText = text;
      w.mappedSection = w.section || '';
      const old = new Map(w.observations.map((p) => [p.id, p]));
      w.observations = result.observations.map((p) =>
        old.get(p.id)?.applied || old.get(p.id)?.dismissed ? old.get(p.id) : p,
      );
      if (apply) {
        for (const p of w.observations)
          if (p.itemId) applyObservation(this.o.context().session, p, w.batchId);
        this.o.changed();
        this.el('walkStatus').textContent =
          'Fields filled as drafts. Review each field and attach its photo before saving.';
      } else this.o.save();
      this.renderResults();
      if (apply && w.observations.length)
        this.el('walkResults').scrollIntoView({
          block: 'start',
          behavior: 'smooth',
        });
    } catch (error) {
      this.el('walkStatus').textContent =
        'Dictation retained. Field mapping is unavailable; retry Fill fields.';
      this.o.error(error.message);
    } finally {
      if (apply) {
        this.routing = false;
        this.sync();
      }
    }
  }
  renderResults() {
    const { machine } = this.o.context(),
      w = this.state();
    if (!this.isBike()) this.el('walkDraft').classList.toggle('hidden', !w.observations.length);
    this.el('walkChecklistSheet').classList.toggle('hidden', !this.isBike());
    this.el('walkMappedDetails').classList.toggle('hidden', !w.observations.length);
    this.el('walkResults').innerHTML = w.observations.length
      ? w.observations
          .map((observation) => {
            const status = observation.applied
              ? observation.reportedIssue || observation.disposition === 'sr'
                ? 'SR · FILLED'
                : observation.disposition === 'ok'
                  ? 'OK · AWAITING CONFIRMATION'
                  : 'DRAFT FILLED'
              : observation.dismissed
                ? 'DISMISSED'
                : this.recording
                  ? 'LIVE SUGGESTION'
                  : 'REVIEW';
            let actions = '';

            if (observation.applied) {
              actions = `
            <button
              class="text-button"
              data-open="${esc(observation.id)}"
              ${this.controlsLocked() ? 'disabled' : ''}
            >Review this field →</button>`;
            } else if (!observation.dismissed && !this.controlsLocked()) {
              const options = machine.items
                .map(
                  (item) => `
                <option value="${esc(item.id)}" ${
                  observation.itemId === item.id ? 'selected' : ''
                }>${esc(item.section)} · ${esc(item.title)}</option>`,
                )
                .join('');
              actions = `
            <label>
              Assign statement
              <select data-assign="${esc(observation.id)}">
                <option value="">Choose field</option>
                ${options}
              </select>
            </label>
            <div class="walk-tools">
              <button class="text-button" data-apply="${esc(observation.id)}">Fill selected field</button>
              <button class="text-button" data-dismiss="${esc(observation.id)}">Dismiss statement</button>
            </div>`;
            }

            return `
          <article class="mapped-statement ${observation.reportedIssue ? 'mapped-fault' : ''}">
            <div class="eyebrow">${esc(observation.section || 'NEEDS ASSIGNMENT')} · ${status}</div>
            <strong>${esc(observation.title)}</strong>
            <p>${esc(observation.text)}</p>
            ${
              observation.reportedIssue
                ? `<span class="fault-tag">${esc(observation.severity)} concern</span>`
                : observation.disposition === 'ok'
                  ? '<span class="ok-tag">OK condition stated</span>'
                  : '<span class="draft-tag">Needs review</span>'
            }
            ${observation.applyError ? `<p>${esc(observation.applyError)}</p>` : ''}
            ${actions}
          </article>`;
          })
          .join('')
      : '<p class="small muted">Checklist fields appear here after speech is interpreted.</p>';
    this.renderChecklistSheet();
    this.renderDashboard();
    this.renderMachineRoute();
  }
  renderMachineRoute() {
    const { machine, session } = this.o.context();
    const profile = machineProfile(machine),
      board = this.el('walkMachineRoute');
    if (!board) return;
    if (!this.isBike()) return;
    this.el('walkRouteName').textContent = `${profile.manufacturer} ${profile.model}`;
    const groupRows = profile.routes.length
      ? routeCoverage(machine, session.entries)
      : [...new Set(machine.items.map((item) => item.section))].map((section) => {
          const items = machine.items.filter((item) => item.section === section);
          return {
            title: section,
            total: items.length,
            confirmed: items.filter((item) => session.entries[item.id]?.confirmed).length,
          };
        });
    this.el('walkRouteRows').innerHTML = groupRows
      .map((route) => {
        const state =
          route.confirmed === route.total ? 'complete' : route.recorded ? 'started' : 'open';
        return `<article class="walk-route-row ${state}">
          <div><strong>${esc(route.title)}</strong>${route.cue ? `<small>${esc(route.cue)}</small>` : ''}</div>
          <b>${route.confirmed}/${route.total} reviewed</b>
        </article>`;
      })
      .join('');
  }
  showRecordView(view) {
    const panels = {
      checklist: 'walkDraft',
      coverage: 'walkMachineRoute',
      evidence: 'walkEvidence',
    };
    for (const [key, id] of Object.entries(panels)) {
      const panel = this.el(id);
      panel.classList.toggle('hidden', this.isBike() ? key !== view : key === 'coverage');
      if (this.isBike() && key === view && key === 'evidence') panel.open = true;
    }
    for (const button of this.el('walkRecordViews').querySelectorAll('button'))
      button.setAttribute('aria-pressed', String(button.dataset.recordView === view));
  }
  renderChecklistSheet() {
    const container = this.el('walkChecklistSheet');
    if (!container || !this.isBike()) return;
    const { machine, session } = this.o.context();
    const filter = this.el('walkChecklistFilter').value;
    let section = '';
    container.innerHTML =
      machine.items
        .map((item) => {
          const entry = session.entries?.[item.id];
          const presentation = checklistPresentation(item, entry);
          if (
            (filter === 'attention' &&
              (presentation.state === 'empty' || presentation.state === 'ok')) ||
            (filter === 'uninspected' && presentation.state !== 'empty')
          )
            return '';
          const heading = item.section !== section ? `<h4>${esc(item.section)}</h4>` : '';
          section = item.section;
          return `${heading}<button class="checklist-sheet-row ${presentation.safety ? 'safety-item' : ''}" data-checklist-open="${esc(item.id)}">
        <span class="sheet-tick ${presentation.state}" aria-hidden="true">${presentation.symbol}</span>
        <span class="sheet-copy">${presentation.safety ? `<mark>${esc(item.title)}</mark>` : esc(item.title)}<small>${esc(presentation.label)}${item.sourcePhotoRequired && !photosFor(entry || {}).length ? ' · Photo required' : ''}</small>${entry?.claim ? `<small class="sheet-evidence">🎙 ${esc(entry.claim.slice(0, 150))}</small>` : ''}${entry?.visualFinding || entry?.result?.visualObservation ? `<small class="sheet-evidence">📷 ${esc((entry.visualFinding || entry.result.visualObservation).slice(0, 150))}</small>` : ''}${entry?.evidenceConflict ? '<small class="sheet-conflict">⚠ Speech and visual disagree</small>' : ''}${entry?.confirmed ? `<small class="sheet-confirmed">Confirmed ${esc(entry.confirmedAt ? new Date(entry.confirmedAt).toLocaleString() : '')}</small>` : ''}</span>
        <span class="check-sources">${presentation.sources}</span>
        <span class="sheet-status"><span class="check-pill ${presentation.state}">${presentation.code}</span>${presentation.severity ? `<span class="severity-tag severity-${esc(presentation.severity)}">${esc(presentation.severity)}</span>` : ''}</span>
      </button>`;
        })
        .join('') || '<p class="checklist-empty muted">No checks match this filter.</p>';
  }
  renderDashboard() {
    const summary = this.el('walkLiveSummary');
    if (!summary) return;
    const { machine, session } = this.o.context();
    const continuous = this.isBike();
    summary.classList.toggle('hidden', !continuous);
    if (!continuous) return;
    const w = this.state();
    const frames = w.videoSnapshots || [];
    const populated = new Set();
    const concerns = new Set();
    const okay = new Set();
    for (const [itemId, entry] of Object.entries(session.entries || {})) {
      if (entry.claim?.trim() || photosFor(entry).length) populated.add(itemId);
      if (entry.reportedIssue) concerns.add(itemId);
      else if (entry.evidenceDisposition === 'ok') okay.add(itemId);
    }
    for (const observation of w.observations || []) {
      if (observation.applied && observation.itemId) populated.add(observation.itemId);
      if (observation.reportedIssue && observation.itemId) concerns.add(observation.itemId);
      else if (observation.disposition === 'ok' && observation.itemId) okay.add(observation.itemId);
    }
    frames.forEach((frame, index) => {
      if (frame.analysis?.checklistItemId && frame.analysis.adequate)
        populated.add(frame.analysis.checklistItemId);
      if (frame.analysis?.possibleFault || frame.analysis?.unresolvedConcern)
        concerns.add(frame.analysis.checklistItemId || `frame-${index}`);
    });
    const required = machine.items.filter((item) => item.required !== false);
    const reviewed = required.filter((item) => session.entries[item.id]?.confirmed).length;
    const coverage = required.length ? Math.round((100 * reviewed) / required.length) : 0;
    this.el('walkPhotoMetric').textContent = frames.length;
    this.el('walkMappedMetric').textContent = populated.size;
    this.el('walkOkMetric').textContent = okay.size;
    this.el('walkFaultMetric').textContent = concerns.size;
    this.el('walkCoverageMetric').textContent = `${coverage}%`;
    const state =
      this.sessionRecording || this.recording
        ? ['RECORDING', 'Recording camera and dictation']
        : this.bikeReviewBusy
          ? ['ANALYZING', 'AI is interpreting the inspection']
          : w.textEdited
            ? ['UPDATED', 'Transcript changed · run AI review again']
            : w.reviewSummary
              ? [
                  w.reviewSummary.status === 'complete' ? 'REVIEWED' : 'REVIEW',
                  concerns.size
                    ? `${concerns.size} concern${concerns.size === 1 ? '' : 's'} found for operator review`
                    : 'Evidence processed; unseen items remain unknown',
                ]
              : frames.length || w.text.trim()
                ? ['SAVED', 'Capture saved; automatic review starts after recording stops']
                : ['READY', 'Start once, then walk around and speak naturally'];
    this.el('walkLiveState').textContent = state[0];
    this.el('walkLiveState').dataset.state = state[0].toLowerCase();
    this.el('walkLiveTitle').textContent = state[1];
    const latest = frames.at(-1);
    this.el('walkLatestFinding').innerHTML = latest
      ? `<img src="${esc(latest.image)}" alt="Latest automatically captured inspection photo">
         <div><strong>${latest.analysis ? esc([latest.analysis.componentPosition, latest.analysis.componentName].filter(Boolean).join(' · ') || 'Component unclear') : `Photo ${frames.length} saved`}</strong>
         <p>${latest.analysis ? esc(latest.analysis.possibleFault || latest.analysis.unresolvedConcern || latest.analysis.visualObservation || 'No visible concern identified in this view.') : 'AI will identify the part and visible condition after you stop recording.'}</p></div>`
      : '<div><strong>No photos yet</strong><p>Move slowly around the vehicle. A photo is saved automatically every 10 seconds; tap Take snapshot for any important view.</p></div>';
    this.el('walkCaptureBadge').textContent = this.sessionRecording
      ? `● Recording · ${frames.length} photo${frames.length === 1 ? '' : 's'}`
      : `${frames.length} photo${frames.length === 1 ? '' : 's'} saved`;
  }
  renderPartGuide() {
    if (!this.isBike()) return;
    const items = this.o.context().machine.items;
    const current = items.findIndex((item) => item.id === this.el('walkPhotoItem').value);
    const item = items[Math.max(0, current)];
    this.el('walkPartTitle').textContent = `${current + 1} of ${items.length} · ${item.title}`;
    this.el('walkPartPrompt').textContent = item.prompt || item.photoHint || '';
    this.el('walkNextPart').disabled = current >= items.length - 1;
  }
  nextPart() {
    const items = this.o.context().machine.items;
    const index = items.findIndex((item) => item.id === this.el('walkPhotoItem').value);
    if (index < 0 || index >= items.length - 1) return;
    this.el('walkPhotoItem').value = items[index + 1].id;
    this.state().activeItemId = items[index + 1].id;
    this.renderPartGuide();
    this.el('walkCaptureStatus').textContent = this.videoStream
      ? `Now showing ${items[index + 1].title}. Aim at it, then tap Take snapshot; automatic stills continue every 10 seconds.`
      : `Selected ${items[index + 1].title}. Start the camera when ready.`;
    this.o.save();
  }
  startVideoSegment() {
    if (!this.sessionRecording || !this.videoStream?.active) return;
    const preferred = [
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4;codecs=h264,aac',
      'video/mp4',
    ].find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(this.videoStream, {
      ...(preferred ? { mimeType: preferred } : {}),
      // At 120 seconds this targets about 24 MB, below the 32 MiB segment limit.
      videoBitsPerSecond: 1500000,
      audioBitsPerSecond: 64000,
    });
    const chunks = [];
    const beganAt = Date.now();
    const capturedAt = new Date(beganAt).toISOString();
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onerror = () => {
      this.o.error('Video recording failed. Stop and retry; inspect the saved segments below.');
      this.stop();
    };
    recorder.onstop = () => {
      clearTimeout(this.videoRotateTimer);
      const mimeType = recorder.mimeType.split(';')[0];
      const blob = new Blob(chunks, { type: mimeType });
      if (this.sessionRecording) {
        try {
          this.startVideoSegment();
        } catch (error) {
          this.o.error(`Could not continue video recording: ${error.message}`);
          this.stop();
        }
      }
      if (blob.size)
        this.commitVideoSegment(
          blob,
          capturedAt,
          Math.min(180, (Date.now() - beganAt) / 1000),
        ).finally(() => {
          if (!this.sessionRecording) {
            this.finalizingVideo = false;
            this.el('walkCaptureStatus').textContent = this.state().videos.every((v) => v.uploaded)
              ? 'Camera off · all video segments saved on server.'
              : 'Camera off · some video segments need upload. Retry or download them below.';
            this.sync();
            this.maybeBikeReview();
          }
        });
      else if (!this.sessionRecording) {
        this.finalizingVideo = false;
        this.sync();
        this.maybeBikeReview();
      }
    };
    recorder.start(1000);
    this.videoRecorder = recorder;
    this.videoRotateTimer = setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, 120000);
  }
  async commitVideoSegment(blob, capturedAt, durationSeconds) {
    const inspectionId = this.o.context().session.id;
    const video = {
      id: crypto.randomUUID(),
      capturedAt,
      elapsedSeconds: Math.max(0, (Date.parse(capturedAt) - this.videoStartedAt) / 1000),
      durationSeconds,
      bytes: blob.size,
      mimeType: blob.type,
      uploaded: false,
      localSaved: false,
    };
    this.state().videos.push(video);
    this.pendingBlobs.set(video.id, blob);
    this.renderVideos();
    try {
      await retainVideo(inspectionId, video.id, blob);
      video.localSaved = true;
    } catch {
      this.o.error(
        'Phone video storage is unavailable. Keep this page open until this video uploads, or download it below.',
      );
    }
    this.o.save();
    await this.retryVideo(video.id);
  }
  async retryVideo(id) {
    if (this.uploadingVideos.has(id)) return;
    const video = this.state().videos.find((v) => v.id === id);
    if (!video || video.uploaded) return;
    const inspectionId = this.o.context().session.id;
    this.uploadingVideos.add(id);
    this.sync();
    this.renderVideos();
    try {
      const blob = this.pendingBlobs.get(id) || (await readVideo(inspectionId, id));
      if (!blob) throw new Error('Video was not found on this phone.');
      const result = await uploadVideo(inspectionId, id, blob, {
        machineId: this.o.context().machine.id,
        resetVersion: this.o.context().session.resetVersion || 0,
      });
      video.uploaded = true;
      video.sha256 = result.sha256;
      delete video.uploadError;
      this.pendingBlobs.delete(id);
      await removeVideo(inspectionId, id).catch(() => {});
      this.o.save();
    } catch (error) {
      video.uploadError = error.message;
      this.o.save();
    } finally {
      this.uploadingVideos.delete(id);
      this.renderVideos();
      this.sync();
      this.maybeBikeReview();
    }
  }
  async downloadVideo(id) {
    const video = this.state().videos.find((v) => v.id === id);
    if (!video) return;
    const blob = video.uploaded
      ? null
      : this.pendingBlobs.get(id) || (await readVideo(this.o.context().session.id, id));
    if (!video.uploaded && !blob) {
      this.o.error('This video is not on the server or this phone.');
      return;
    }
    const url = blob ? URL.createObjectURL(blob) : videoUrl(this.o.context().session.id, id);
    const link = document.createElement('a');
    link.href = url;
    link.download = `inspection-${this.o.context().session.id}-${id}.${video.mimeType === 'video/mp4' ? 'mp4' : 'webm'}`;
    link.click();
    if (blob) setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  renderVideos() {
    const container = this.el('walkVideos');
    if (!container || !this.isBike()) return;
    const videos = this.state().videos;
    container.innerHTML = videos.length
      ? videos
          .map(
            (video, index) => `<article class="walk-video-record">
              <strong>Video ${index + 1} · ${Math.round(video.durationSeconds)}s · ${(video.bytes / 1048576).toFixed(1)} MB</strong>
              <span class="small ${video.uploaded ? 'video-saved' : 'video-pending'}">${video.uploaded ? 'Saved on server' : this.uploadingVideos.has(video.id) ? 'Uploading…' : video.localSaved ? 'Saved on phone · server retry needed' : 'Saving video…'}</span>
              ${video.uploaded ? `<video controls playsinline preload="none" src="${videoUrl(this.o.context().session.id, video.id)}"></video>` : ''}
              ${video.uploadError ? `<p class="small">${esc(video.uploadError)}</p>` : ''}
              <div class="walk-tools">${!video.uploaded ? `<button class="text-button" data-video-retry="${esc(video.id)}">Retry upload</button>` : ''}<button class="text-button" data-video-download="${esc(video.id)}">Download</button></div>
            </article>`,
          )
          .join('')
      : '<p class="small muted">Video segments appear here during the inspection.</p>';
  }
  async startCapture() {
    if (this.cameraStarting) return;
    this.cameraStarting = true;
    if (this.isBike()) {
      this.state().reviewRequested = false;
      delete this.state().reviewSummary;
    }
    const token = ++this.captureToken;
    this.sync();
    try {
      if (!this.videoStream) {
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
          throw new Error(
            'Continuous camera capture needs a secure HTTPS connection and camera permission.',
          );
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: this.isBike() ? 1920 : 1280 },
            height: { ideal: this.isBike() ? 1080 : 720 },
            frameRate: { ideal: this.isBike() ? 15 : 30 },
          },
          audio: this.isBike() ? this.audioConstraints() : false,
        });
        if (token !== this.captureToken) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        this.videoStream = stream;
        this.videoStartedAt = Date.now() - (this.state().videoElapsedMs || 0);
        this.el('walkVideo').srcObject = stream;
        this.el('walkVideoStage').classList.remove('hidden');
        this.el('walkCameraStop').classList.remove('hidden');
        await this.el('walkVideo').play();
        if (!this.el('walkVideo').videoWidth)
          await new Promise((resolve, reject) => {
            const video = this.el('walkVideo');
            const timeout = setTimeout(() => {
              video.removeEventListener('loadeddata', ready);
              reject(new Error('Camera preview did not become ready.'));
            }, 8000);
            const ready = () => {
              if (!video.videoWidth) return;
              clearTimeout(timeout);
              video.removeEventListener('loadeddata', ready);
              resolve();
            };
            video.addEventListener('loadeddata', ready);
            ready();
          });
        if (token !== this.captureToken) return;
        this.el('walkCaptureStatus').textContent = this.isBike()
          ? 'Camera and microphone on · video is recording'
          : 'Camera on · timestamped stills only · no video saved';
        if (this.isBike()) {
          this.sessionRecording = true;
          this.startVideoSegment();
          navigator.wakeLock
            ?.request('screen')
            .then((lock) => {
              if (this.sessionRecording) this.wakeLock = lock;
              else lock.release().catch(() => {});
            })
            .catch(() => {});
        }
        await this.captureSnapshot();
        this.videoTimer = setInterval(() => this.captureSnapshot(), 10000);
      }
      if (token !== this.captureToken) return;
      await this.voice.start('browser', this.isBike() ? this.videoStream : null);
      if (!this.voice.recording) this.stopVideo();
      else
        this.el('walkStatus').textContent = this.isBike()
          ? 'Video and live dictation are active. Describe the vehicle freely; audio clips finalize every 2 minutes while video keeps recording.'
          : 'Voice and camera are active. Keep the inspected part in view; dictation clips stop after 2 minutes.';
    } catch (error) {
      this.stopVideo();
      this.o.error(error.message || 'Could not start combined voice and camera capture.');
    } finally {
      this.cameraStarting = false;
      this.sync();
    }
  }
  async captureSnapshot(manual = false) {
    const w = this.state(),
      video = this.el('walkVideo');
    if (!this.videoStream || !video.videoWidth || this.snapshotBusy) return;
    this.snapshotBusy = true;
    try {
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight)),
        canvas = document.createElement('canvas'),
        context = this.o.context();
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const pixels = canvas.getContext('2d');
      pixels.drawImage(video, 0, 0, canvas.width, canvas.height);
      let warning = '';
      try {
        const imageData = pixels.getImageData(0, 0, canvas.width, canvas.height);
        warning =
          exposureWarning(imageData.data) ||
          focusWarning(imageData.data, canvas.width, canvas.height);
      } catch {
        // Pixel diagnostics are advisory; never discard the captured evidence.
      }
      const mappingCurrent = w.mappedText === w.text && w.mappedSection === w.section;
      const latest = mappingCurrent
        ? [...w.observations].reverse().find((row) => row.itemId && !row.dismissed)
        : null;
      const activeId = this.isBike() ? null : latest?.itemId;
      const guided = context.session?.guided;
      const guidedStage =
        guided &&
        !guided.checkpoints[guided.stageId] &&
        activeStage(context.machine.guidedPlan, guided);
      const frame = {
        id: crypto.randomUUID(),
        image: canvas.toDataURL('image/jpeg', 0.8),
        ...(context.machine?.id && context.session?.id
          ? { machineId: context.machine.id, inspectionId: context.session.id }
          : {}),
        captureWarning: warning,
        ...(guidedStage ? { guidedStageId: guidedStage.id } : {}),
        capturedAt: new Date().toISOString(),
        elapsedSeconds: Math.floor((Date.now() - this.videoStartedAt) / 1000),
        transcript: w.text.slice(-1200),
        suggestedItemId: activeId || null,
        selectedItemId: activeId || '',
        suggestedStatement: latest?.text || '',
      };
      w.videoSnapshots.push(frame);
      this.guide?.render();
      this.renderSnapshots();
      this.o.save();
      this.el('walkCaptureStatus').textContent =
        warning ||
        (this.isBike()
          ? `Recording video · ${w.videoSnapshots.length} stills · ${w.videos.length} saved segment(s)`
          : `Camera on · ${w.videoSnapshots.length} timestamped frames · no video saved`);
    } catch (error) {
      this.el('walkCaptureStatus').textContent = 'Camera is on, but a frame could not be saved.';
      this.o.error(error.message || 'Could not capture a camera frame.');
    } finally {
      this.snapshotBusy = false;
    }
  }
  stopVideo(recordElapsed = true) {
    this.sessionRecording = false;
    this.autoVoiceRestart = false;
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    ++this.captureToken;
    clearInterval(this.videoTimer);
    clearTimeout(this.videoRotateTimer);
    this.videoTimer = null;
    if (this.videoRecorder) {
      this.finalizingVideo = true;
      if (this.videoRecorder.state === 'recording') this.videoRecorder.stop();
      this.sync();
    }
    this.videoRecorder = null;
    if (recordElapsed && this.videoStartedAt)
      this.state().videoElapsedMs = Math.max(
        this.state().videoElapsedMs || 0,
        Date.now() - this.videoStartedAt,
      );
    this.videoStartedAt = 0;
    this.videoStream?.getTracks().forEach((track) => track.stop());
    this.videoStream = null;
    this.snapshotBusy = false;
    const video = this.el('walkVideo');
    if (video) {
      video.srcObject = null;
      this.el('walkVideoStage').classList.add('hidden');
    }
    const stop = this.el('walkCameraStop');
    if (stop) stop.classList.add('hidden');
    const status = this.el('walkCaptureStatus');
    if (status)
      status.textContent = cameraStoppedMessage(this.state(), this.finalizingVideo, this.isBike());
  }
  renderSnapshots() {
    const container = this.el('walkSnapshots');
    if (!container) return;
    const { machine } = this.o.context(),
      frames = this.state().videoSnapshots;
    container.innerHTML = frames
      .map((frame, index) => {
        const elapsedTime = `00:${String(Math.floor(frame.elapsedSeconds / 60)).padStart(
          2,
          '0',
        )}:${String(frame.elapsedSeconds % 60).padStart(2, '0')}`;
        const attachedItem = machine.items.find((item) => item.id === frame.appliedItemId);
        const attachmentText = frame.appliedItemId
          ? ` · attached to ${esc(attachedItem?.title || frame.appliedItemId)}`
          : '';
        const itemOptions = machine.items
          .map(
            (item) => `
              <option value="${esc(item.id)}" ${frame.selectedItemId === item.id ? 'selected' : ''}>
                ${esc(item.section)} · ${esc(item.title)}
              </option>`,
          )
          .join('');
        const attachControl = frame.appliedItemId
          ? ''
          : `
            <label>
              Attach frame to check
              <select data-frame-field="${index}" ${this.controlsLocked() ? 'disabled' : ''}>
                <option value="">Choose checklist field</option>
                ${itemOptions}
              </select>
            </label>
            <button
              class="text-button"
              data-attach-frame="${index}"
              ${!frame.selectedItemId || this.controlsLocked() ? 'disabled' : ''}
            >Attach still to field</button>`;

        return `
          <article class="video-frame">
            <img
              src="${esc(frame.image)}"
              alt="Inspection camera frame at ${frame.elapsedSeconds}s"
            >
            <div>
              <strong>${elapsedTime}</strong>
              <span class="small muted">
                ${esc(new Date(frame.capturedAt).toLocaleTimeString())}${attachmentText}
              </span>
              <p>${esc(frame.transcript || 'No transcript available at capture time.')}</p>
              ${frame.captureWarning ? `<p class="fault-tag">${esc(frame.captureWarning)}</p>` : ''}
              ${frame.analysis ? `<p><strong>AI component:</strong> ${esc([frame.analysis.componentPosition, frame.analysis.componentName].filter(Boolean).join(' · ') || 'Unidentified')} · ${esc(frame.analysis.visualObservation || 'View unclear.')}${frame.analysis.possibleFault || frame.analysis.unresolvedConcern ? ` · Possible ${esc(frame.analysis.defectType || 'concern')} requiring review: ${esc(frame.analysis.possibleFault || frame.analysis.unresolvedConcern)}${frame.analysis.severitySuggestion && frame.analysis.severitySuggestion !== 'unknown' ? ` · suggested severity ${esc(frame.analysis.severitySuggestion)}` : ''}` : ''}</p>` : ''}
              ${frame.applyError ? `<p class="fault-tag">${esc(frame.applyError)}</p>` : ''}
              ${attachControl}
            </div>
          </article>`;
      })
      .join('');
    this.renderDashboard();
  }
  renderRecordings() {
    this.el('walkRecordings').innerHTML = this.state()
      .audioClips.map(
        (c, n) =>
          `<div class="walk-audio"><span>Note ${n + 1} · ${esc(c.createdAt)}</span><audio controls src="${esc(c.audio)}"></audio><p>${highlightedTranscript(c)}</p><p class="small muted">${esc(captureDiagnostics(c))}</p>${c.reviewReason ? `<p>${esc(c.reviewReason)}</p>` : ''}${!c.transcribed ? `<button data-retry="${n}" class="text-button" ${this.controlsLocked() ? 'disabled' : ''}>Retry transcript</button>` : ''}${clipNeedsReview(c) ? `<button data-review="${n}" class="text-button" ${this.controlsLocked() ? 'disabled' : ''}>I reviewed and entered this recording</button>` : ''}</div>`,
      )
      .join('');
  }
  maybeBikeReview() {
    if (
      !this.isBike() ||
      !this.state().reviewRequested ||
      this.bikeReviewBusy ||
      this.bikeReviewScheduled
    )
      return;
    if (
      this.sessionRecording ||
      this.recording ||
      this.working ||
      this.finalizingVideo ||
      this.uploadingVideos.size
    )
      return;
    this.bikeReviewScheduled = true;
    setTimeout(() => {
      this.bikeReviewScheduled = false;
      if (!this.state().reviewRequested) return;
      this.state().reviewRequested = false;
      this.reviewBike();
    }, 0);
  }
  reviewProgress(message) {
    this.el('walkReviewProgress').textContent = message;
    this.el('walkStatus').textContent = message;
  }
  pipelineStage(active, failed = false) {
    const order = ['audio', 'mapping', 'vision', 'validation', 'checklist', 'summary'];
    const index = order.indexOf(active);
    const pipeline = this.el('walkPipeline');
    if (!pipeline?.querySelectorAll) return;
    pipeline.querySelectorAll('[data-stage]').forEach((element) => {
      const step = order.indexOf(element.dataset.stage);
      element.dataset.state =
        active === 'pending'
          ? 'pending'
          : failed && step === index
            ? 'error'
            : step < index || (!active && !failed)
              ? 'done'
              : step === index
                ? 'active'
                : 'pending';
    });
  }
  async reviewBike() {
    if (!this.isBike() || this.controlsLocked() || this.bikeReviewBusy) return;
    const { machine, session } = this.o.context();
    const w = this.state();
    if (!w.videos.length && !w.audioClips.length && !w.videoSnapshots.length && !w.text.trim()) {
      this.o.error('Record an inspection before running the AI review.');
      return;
    }
    const pendingVideoUploads = w.videos.filter((video) => !video.uploaded);
    this.bikeReviewBusy = true;
    this.pipelineStage('audio');
    this.o.error('');
    this.sync();
    try {
      for (let index = 0; index < w.audioClips.length; index++) {
        const clip = w.audioClips[index];
        if (clip.editedAt || (clip.transcribed && clip.policyVersion === 'capture-quality-v1'))
          continue;
        this.reviewProgress(
          `Checking original microphone audio ${index + 1} of ${w.audioClips.length}…`,
        );
        try {
          const result = await this.o.api('/api/transcribe', {
            machineId: machine.id,
            itemId: machine.items[0].id,
            inspectionId: session.id,
            audio: clip.pcmAudio || clip.audio,
            wholeInspection: true,
            language: 'en',
            guidedStageId: clip.guidedStageId,
          });
          if (clip.text && clip.text !== result.text)
            (clip.asrHistory ||= []).push({
              text: clip.text,
              model: clip.model,
              changedAt: new Date().toISOString(),
            });
          Object.assign(clip, result, { transcribed: true, reviewed: false });
          if (clip.pcmAudio) {
            clip.transcriptionAudioSha256 = result.audioSha256 || '';
            delete clip.pcmAudio;
          }
          delete clip.transcriptionError;
        } catch (error) {
          clip.transcriptionError = error.message;
          clip.requiresReview = true;
        }
        this.o.save();
      }
      const preferredAudio = finalAudioSources(w);
      for (let index = 0; index < w.videos.length; index++) {
        const video = w.videos[index];
        if (!video.uploaded) continue;
        if (audioCoversVideo(video, preferredAudio)) continue;
        if (
          video.transcriptReady &&
          !video.transcriptWarning &&
          video.policyVersion === 'capture-quality-v1'
        )
          continue;
        this.reviewProgress(`Transcribing full video audio ${index + 1} of ${w.videos.length}…`);
        let result;
        try {
          result = await this.o.api('/api/transcribe/video', {
            machineId: machine.id,
            inspectionId: session.id,
            recordingId: video.id,
            language: 'en',
          });
        } catch (error) {
          video.transcriptWarning = error.message;
          this.o.save();
          continue;
        }
        video.transcript = result.text || '';
        video.segments = result.segments || [];
        video.transcriptReady = true;
        video.transcriptWarning = result.warning || '';
        video.requiresReview = result.requiresReview || Boolean(result.warning);
        video.audioQuality = result.audioQuality;
        video.words = result.words || [];
        video.policyVersion = result.policyVersion;
        this.o.save();
      }
      const sources = speechSources(w);
      const fullText = sources.map((source) => source.text).join('\n');
      const correctedTranscript = Boolean(w.operatorTranscript || w.textEdited);
      if (!correctedTranscript && fullText) {
        w.text = fullText.slice(0, 12000);
        this.el('walkText').value = w.text;
      }
      const chunks = correctedTranscript ? [w.text] : sources.map((source) => source.text);
      const speechNeedsReview =
        w.transcriptApprovedText !== w.text &&
        (sources.some((source) => source.requiresReview && !source.reviewed) ||
          w.audioClips.some((clip) => clip.transcriptionError) ||
          correctedTranscript);
      w.speechNeedsReview = speechNeedsReview;
      this.el('walkAcceptTranscript').classList.toggle('hidden', !speechNeedsReview);
      this.el('walkSpeechReview').innerHTML = speechNeedsReview
        ? '<p>Check highlighted words, numbers and negations against the original audio. Edit the transcript above if needed, then confirm it.</p>' +
          sources.map(highlightedTranscript).join('<br>')
        : '';
      const observations = [];
      this.pipelineStage('mapping');
      for (let index = 0; index < chunks.length; index++) {
        const text = chunks[index].trim();
        if (!text) continue;
        this.reviewProgress(`Mapping spoken observations ${index + 1} of ${chunks.length}…`);
        const mapped = await this.o.api('/api/interpret-narration', {
          machineId: machine.id,
          text,
        });
        const source = correctedTranscript ? null : sources[index];
        for (const observation of mapped.observations || []) {
          observations.push({
            ...observation,
            id: `${index}-${observation.id}`,
            audioSourceId: source?.id,
            audioSourceType: source?.source,
            audioCapturedAt: source?.capturedAt,
            words: matchedWords(source, observation.text),
          });
        }
        if (mapped.warning) w.mappingWarning = mapped.warning;
      }
      // Only replace entries generated by the previous automatic review. Preserve manual edits.
      const removed = new Set();
      for (const [itemId, entry] of Object.entries(session.entries)) {
        if (entry.autoGenerated) {
          delete session.entries[itemId];
          removed.add(itemId);
        }
      }
      w.observations = observations;
      w.batchId = crypto.randomUUID();
      for (const observation of observations) {
        // A transcript-level confirmation resolves protected-word review locks
        // (for example "no leaks"). The mapped evidence can then be confirmed
        // with the rest of the reviewed OK/SR results.
        if (w.transcriptApprovedText === w.text) observation.requiresReview = false;
        if (observation.itemId && !speechNeedsReview) {
          const prior = session.entries[observation.itemId];
          if (applyObservation(session, observation, w.batchId) && !prior)
            session.entries[observation.itemId].autoGenerated = true;
        }
      }
      w.mappedText = w.text;
      w.mappedSection = '';
      w.textEdited = false;
      w.operatorTranscript = correctedTranscript;
      await this.addTimedFaultStills(observations);
      const frames = w.videoSnapshots;
      for (const frame of frames) {
        const narration = correctedTranscript
          ? ''
          : frame.timedQuote || narrationNearFrame(frame, sources);
        if (
          frame.analysisNarration !== narration ||
          frame.analysisMachine !== machine.id ||
          frame.analysis?.validationWarning ||
          !frame.analysis?.quality
        )
          delete frame.analysis;
        frame.reviewNarration = narration;
        if (removed.has(frame.appliedItemId)) delete frame.appliedItemId;
        if (!frame.appliedItemId) {
          frame.suggestedItemId = null;
          frame.selectedItemId = '';
        }
      }
      this.o.save();
      const pendingFrames = frames.filter((frame) => !frame.analysis);
      const imageErrors = [];
      this.pipelineStage('vision');
      for (let start = 0; start < pendingFrames.length; start += 4) {
        const batch = pendingFrames.slice(start, start + 4);
        this.reviewProgress(
          `Interpreting remaining images ${start + 1}–${Math.min(start + 4, pendingFrames.length)} of ${pendingFrames.length}…`,
        );
        let result;
        try {
          result = await this.o.api('/api/review-frames', {
            machineId: machine.id,
            frames: batch.map((frame) => ({
              image: frame.image,
              elapsedSeconds: Math.round(frame.elapsedSeconds),
              narration: frame.reviewNarration,
            })),
          });
        } catch (error) {
          imageErrors.push(error.message);
          for (const frame of batch) frame.reviewError = error.message;
          this.o.save();
          continue;
        }
        for (let offset = 0; offset < batch.length; offset++) {
          const frame = batch[offset];
          const analysis = result.frames.find((row) => row.frameIndex === offset);
          if (!analysis) throw new Error('AI skipped an inspection image. Retry the review.');
          frame.analysis = analysis;
          frame.analysis.frameId = frame.id;
          frame.analysis.elapsedSeconds = frame.elapsedSeconds;
          frame.analysisNarration = frame.reviewNarration;
          frame.analysisMachine = machine.id;
          delete frame.reviewError;
          frame.transcript = correctedTranscript
            ? 'Transcript corrected by operator; compare with full text.'
            : frame.reviewNarration;
        }
        this.o.save();
      }
      for (const frame of frames) {
        const analysis = frame.analysis;
        if (frame.timedForItemId && analysis && analysis.checklistItemId !== frame.timedForItemId) {
          frame.applyError =
            'Timed still shows a different or uncertain component. Take a close-up of the reported part.';
          continue;
        }
        if (frame.timedForItemId && analysis) delete frame.applyError;
        if (analysis?.checklistItemId && analysis.adequate) {
          frame.suggestedItemId = analysis.checklistItemId;
          const exists = session.entries[analysis.checklistItemId];
          if (!frame.appliedItemId) applyVideoSnapshot(session, frame, analysis.checklistItemId);
          if (!exists && session.entries[analysis.checklistItemId])
            session.entries[analysis.checklistItemId].autoGenerated = true;
        }
      }
      this.pipelineStage('validation');
      for (const item of machine.items) {
        const related = frames.filter(
          (frame) =>
            frame.analysis?.checklistItemId === item.id &&
            frame.analysis.adequate &&
            (!frame.timedForItemId || frame.timedForItemId === item.id),
        );
        if (!related.length) continue;
        const entry = (session.entries[item.id] ||= {
          claim: '',
          photos: [],
          audioClips: [],
          autoGenerated: true,
        });
        entry.photoResults = related.map((frame) => frame.analysis);
        entry.result = combineChecks(entry.photoResults);
        const concerns = related
          .map((frame) => frame.analysis)
          .filter((analysis) => analysis.possibleFault);
        const decision = applyEvidenceDecision(entry, item);
        if (concerns.length) {
          const finding = [...new Set(concerns.map((analysis) => analysis.possibleFault))].join(
            '; ',
          );
          entry.visualFinding = finding;
          if (!entry.claim?.trim())
            entry.claim = `AI-suspected visible concern (unconfirmed): ${finding}`.slice(0, 4000);
          if (decision.status === 'sr') entry.faultLocation ||= concerns[0].location || item.title;
          else if (decision.conflict)
            entry.conflictNote =
              'Speech and visual evidence disagree — confirm the actual condition.';
        } else if (!entry.claim?.trim()) {
          const visible = [
            ...new Set(
              related.map((frame) => frame.analysis.visualObservation?.trim()).filter(Boolean),
            ),
          ];
          if (visible.length)
            entry.claim = `Photo evidence (draft): ${visible.join('; ')}`.slice(0, 4000);
        } else if (decision.status !== 'sr') {
          entry.visualFinding = [
            ...new Set(
              related.map((frame) => frame.analysis.visualObservation?.trim()).filter(Boolean),
            ),
          ].join('; ');
        }
        entry.aiReviewedAt = new Date().toISOString();
      }
      this.pipelineStage('checklist');
      const counts = bikeReviewCounts(frames);
      const unmappedStatements = observations.filter((row) => !row.applied).length;
      const evidenceConflicts = Object.values(session.entries).filter(
        (entry) => entry.evidenceConflict,
      ).length;
      const comparisonWarnings = frames.filter((frame) => frame.analysis?.validationWarning);
      const timedMismatches = frames.filter(
        (frame) => frame.timedForItemId && frame.analysis && frame.applyError,
      ).length;
      w.reviewSummary = {
        status:
          imageErrors.length || comparisonWarnings.length || pendingVideoUploads.length
            ? 'incomplete'
            : !counts.assigned
              ? 'needs_evidence'
              : speechNeedsReview || unmappedStatements || evidenceConflicts || timedMismatches
                ? 'needs_review'
                : 'complete',
        message: imageErrors.length
          ? 'Some images could not be processed. Retry the remaining images.'
          : comparisonWarnings.length
            ? 'Some speech and photo comparisons could not finish. Retry the review.'
            : pendingVideoUploads.length
              ? `Available microphone audio and images were analyzed. ${pendingVideoUploads.length} video segment(s) still need upload; retry them to complete the review.`
              : !counts.assigned
                ? `No usable views of this ${this.vehicleNoun()} were matched. Show its components clearly; dark or unrelated scenes cannot verify them.`
                : speechNeedsReview
                  ? 'Images processed. Confirm uncertain speech before checklist fields are filled.'
                  : unmappedStatements
                    ? 'Evidence processed. Assign or dismiss the remaining spoken statements.'
                    : evidenceConflicts
                      ? 'Speech and photos disagree. Open the flagged checks to review the evidence.'
                      : timedMismatches
                        ? 'A timed still could not be linked to the stated component. Capture a clear close-up.'
                        : 'Captured evidence processed. Unseen components remain unknown.',
        error: imageErrors.join(' '),
        framesReviewed: counts.reviewed,
        totalFrames: counts.total,
        assignedFrames: counts.assigned,
        concerns: counts.concerns,
        mappedStatements: observations.filter((row) => row.applied).length,
        unmappedStatements,
        evidenceConflicts,
        comparisonWarnings: comparisonWarnings.length,
        timedMismatches,
        okCandidates: Object.values(session.entries).filter(
          (entry) => entry.evidenceDisposition === 'ok' && !entry.reportedIssue,
        ).length,
        serviceRequired: Object.values(session.entries).filter(
          (entry) => entry.reportedIssue || entry.evidenceDisposition === 'sr',
        ).length,
        draftResults: Object.values(session.entries).filter(
          (entry) =>
            entry.claim?.trim() && !['ok', 'sr', 'recorded'].includes(entry.evidenceDisposition),
        ).length,
        transcriptionWarnings: w.videos.filter((video) => video.transcriptWarning).length,
        pendingVideoUploads: pendingVideoUploads.length,
        mappingWarning: w.mappingWarning || '',
        reviewedAt: new Date().toISOString(),
      };
      delete session.computedReport;
      this.pipelineStage('summary');
      this.o.changed();
      this.reviewProgress(
        `${w.reviewSummary.message} ${counts.reviewed}/${counts.total} images processed; ${w.reviewSummary.mappedStatements} statements filled; ${w.reviewSummary.okCandidates} OK candidate(s); ${w.reviewSummary.serviceRequired} SR item(s); ${w.reviewSummary.unmappedStatements} statements need review.`,
      );
      this.pipelineStage('');
    } catch (error) {
      w.reviewSummary = {
        status: 'incomplete',
        error: error.message,
        reviewedAt: new Date().toISOString(),
        ...bikeReviewCounts(w.videoSnapshots),
        framesReviewed: bikeReviewCounts(w.videoSnapshots).reviewed,
        mappedStatements: w.observations.filter((row) => row.itemId).length,
      };
      this.o.changed();
      this.reviewProgress(
        `AI review incomplete: ${error.message}. Your recording and completed analysis are saved. Tap Run AI review again.`,
      );
      const pipeline = this.el('walkPipeline');
      const active = pipeline?.querySelector
        ? pipeline.querySelector('[data-state="active"]')?.dataset.stage || 'audio'
        : 'audio';
      this.pipelineStage(active, true);
      this.o.error(error.message);
    } finally {
      this.bikeReviewBusy = false;
      this.sync();
      this.renderSnapshots();
      this.renderResults();
    }
    // Keep the operator on the checklist after AI review so OK, SR and draft rows can be checked.
  }
  stop() {
    if (this.recording) this.voice.stop();
    this.stopVideo();
  }
}
