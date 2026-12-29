import { photosFor } from './flow.js';
import { videoUrl } from './video-evidence.js';
import { checklistPresentation } from './checklist-presentation.js';

const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  );

const elapsed = (value) =>
  `00:${String(Math.floor((value || 0) / 60)).padStart(2, '0')}:${String(
    (value || 0) % 60,
  ).padStart(2, '0')}`;

function renderTimeline(machine, snapshots) {
  if (!snapshots.length) {
    return '<h2>Camera evidence timeline</h2><p>No timestamped camera frames were saved.</p>';
  }

  const frames = [...snapshots]
    .sort((left, right) => left.elapsedSeconds - right.elapsedSeconds)
    .map((frame) => {
      const target = machine.items.find((item) => item.id === frame.appliedItemId);
      const suggested = machine.items.find((item) => item.id === frame.suggestedItemId);
      const assignment = target
        ? `Attached to ${esc(target.section)} · ${esc(target.title)}`
        : suggested
          ? `Suggested check: ${esc(suggested.title)} · not attached`
          : 'Not assigned to a checklist field';

      return `
        <article class="report-item video-report-frame">
          <img src="${esc(frame.image)}" loading="lazy" alt="Inspection still at ${elapsed(frame.elapsedSeconds)}">
          <div>
            <div class="eyebrow">${elapsed(frame.elapsedSeconds)} · ${esc(
              new Date(frame.capturedAt).toLocaleString(),
            )}</div>
            <p>${esc(frame.transcript || 'No transcript at capture time.')}</p>
            <p class="muted">${assignment}</p>
            ${frame.timedForItemId ? '<p class="small muted">Recovered from saved video near the spoken fault</p>' : ''}
            ${frame.applyError ? `<p class="notice">${esc(frame.applyError)}</p>` : ''}
            ${frame.analysis ? `<p><strong>AI component:</strong> ${esc([frame.analysis.componentPosition, frame.analysis.componentName].filter(Boolean).join(' · ') || 'Unidentified')}</p><p><strong>Visual observation:</strong> ${esc(frame.analysis.visualObservation || 'No clear visual observation.')}</p><p>${frame.analysis.possibleFault ? `<strong>Possible ${esc(frame.analysis.defectType || 'concern')}:</strong> ${esc(frame.analysis.possibleFault)}${frame.analysis.severitySuggestion && frame.analysis.severitySuggestion !== 'unknown' ? ` · suggested severity ${esc(frame.analysis.severitySuggestion)}` : ''}` : `Assessment: ${esc(frame.analysis.result)}${frame.analysis.limitations ? ` · ${esc(frame.analysis.limitations)}` : ''}`}</p>` : ''}
          </div>
        </article>`;
    })
    .join('');

  return `
    <h2>Camera evidence timeline · ${snapshots.length} frame${
      snapshots.length === 1 ? '' : 's'
    }</h2>
    <p class="small muted">Timestamped stills from the continuous recording. Each AI finding remains an unconfirmed suggestion; views that could not be assessed remain unknown.</p>
    <div class="video-report-timeline">${frames}</div>`;
}

export function faultReplay(session, quote, photo) {
  const videos = (session.walkthrough?.videos || []).filter((clip) => clip.uploaded);
  const wordStart = quote?.words?.[0]?.start;
  const source = videos.find((video) => video.id === quote?.audioSourceId);
  const spokenAt =
    Number.isFinite(wordStart) && (source || quote?.audioSourceType === 'microphone')
      ? Date.parse(source?.capturedAt || quote.audioCapturedAt) + wordStart * 1000
      : NaN;
  for (const timestamp of [spokenAt, Date.parse(photo?.capturedAt)]) {
    const video = videos.find((clip) => {
      const start = Date.parse(clip.capturedAt);
      return timestamp >= start && timestamp < start + clip.durationSeconds * 1000;
    });
    if (!video) continue;
    const at = (timestamp - Date.parse(video.capturedAt)) / 1000;
    const start = Math.max(0, Math.min(at - 1, video.durationSeconds - 5));
    const end = Math.min(video.durationSeconds, start + 5);
    return `${videoUrl(session.id, video.id)}#t=${start.toFixed(2)},${end.toFixed(2)}`;
  }
  return '';
}

function faultEvidence(session, fault) {
  const entry = session.entries[fault.itemId] || {};
  const quote = entry.mappedEvidence?.find((evidence) => evidence.disposition === 'sr');
  const visual = entry.photoResults?.find((result) => result.possibleFault && result.frameId);
  const photo = photosFor(entry).find((frame) => visual && frame.frameId === visual.frameId);
  const clip = faultReplay(session, quote, photo);
  const audio = session.walkthrough?.audioClips?.find(
    (source) => source.id === quote?.audioSourceId,
  );
  return `
    ${quote ? `<blockquote>${esc(quote.text)}</blockquote>` : ''}
    ${photo ? `<figure><img class="fault-source-photo" src="${esc(photo.image)}" loading="lazy" alt="Evidence for ${esc(fault.title)}"><figcaption>${esc(visual.possibleFault)}</figcaption></figure>` : ''}
    ${clip ? `<a class="button secondary" href="${esc(clip)}" target="_blank" rel="noopener">Play evidence clip</a>` : audio ? `<audio controls preload="none" aria-label="Source dictation for ${esc(fault.title)}" src="${esc(audio.audio)}"></audio>` : ''}
    ${fault.reviewed ? `<p class="small">Reviewed by ${esc(entry.confirmedBy || 'operator')}${entry.confirmedAt ? ' · ' + esc(new Date(entry.confirmedAt).toLocaleString()) : ''}</p>` : ''}`;
}

function renderFaults(session, faults) {
  if (!faults.length) {
    return '<p>No faults currently reported in the observed fields. Uninspected fields remain unknown.</p>';
  }

  return faults
    .map(
      (fault) => `
        <article class="report-item fault-item severity-${esc(fault.severity)}">
          <div class="eyebrow">${fault.safetyHighlighted ? '⚠ SAFETY ITEM · ' : ''}${esc(fault.section)} · ${
            fault.reviewed ? 'REVIEWED' : 'UNREVIEWED CONCERN'
          }</div>
          <div class="fault-heading"><h3>${esc(fault.title)}</h3><span class="severity-tag severity-${esc(fault.severity)}">${esc(fault.severity)}</span></div>
          <p>${esc(fault.observation)}</p>
          <p><strong>Location:</strong> ${esc(fault.location)}</p>
          ${faultEvidence(session, fault)}
          <button class="text-button" data-item="${esc(fault.itemId)}">Review evidence →</button>
        </article>`,
    )
    .join('');
}

function renderGuide(guide) {
  if (!guide) return '';
  const identity = guide.identity;
  return `<section class="report-item">
    <h2>Guided capture</h2>
    ${
      identity
        ? `<p><strong>${esc(identity.name)}</strong> · ${esc(identity.designation)} · ${esc(identity.assetId)}</p>
    <p class="small muted">Operator declaration · ${esc(new Date(identity.declaredAt).toLocaleString())}${identity.recordedBy ? ` · Recorded by ${esc(identity.recordedBy)}` : ''}</p>`
        : ''
    }
    <ol>${guide.stages
      .map(
        (
          stage,
        ) => `<li><strong>${esc(stage.title)}</strong> · ${esc(stage.status)} · ${stage.reviewed}/${stage.total} reviewed
      ${stage.reason ? `<br><span class="small">Deferral reason · ${esc(stage.reason)}</span>` : ''}
      ${stage.markedAt ? `<br><time class="small muted" datetime="${esc(stage.markedAt)}">${esc(new Date(stage.markedAt).toLocaleString())}</time>` : ''}
    </li>`,
      )
      .join('')}</ol>
  </section>`;
}

function renderReadout(items = []) {
  if (!items.length) return '<p>No checklist readout is available.</p>';
  let section = '';
  return items
    .map((item) => {
      const heading = item.section !== section ? `<h3>${esc(item.section)}</h3>` : '';
      section = item.section;
      const statusClass = String(item.status || 'draft').toLowerCase();
      const safety = item.safetyHighlighted || item.safety;
      return `${heading}<button class="summary-readout-row status-${statusClass}" data-readout-status="${esc(statusClass)}" data-item="${esc(item.itemId)}">
      <span>${safety && statusClass === 'sr' ? '⚠ ' : ''}${esc(item.title)}</span>
      <strong>${esc(statusClass.toUpperCase())}${item.severity ? ` · ${esc(item.severity.toUpperCase())}` : ''}</strong>
      <small>${esc(item.reason || 'No reason recorded')}</small>
      <small>Review / correct field →</small>
    </button>`;
    })
    .join('');
}

function renderUnassigned(observations = []) {
  const unresolved = observations.filter(
    (observation) => !observation.applied && !observation.dismissed,
  );
  if (!unresolved.length) {
    return '<p>No unresolved statements in the current note.</p>';
  }

  return unresolved
    .map(
      (observation) => `
        <article class="report-item">
          <p>${esc(observation.text)}</p>
          <p>${esc(observation.reason)}</p>
        </article>`,
    )
    .join('');
}

function renderSectionCoverage(sections) {
  return sections
    .map(
      (section) => `
        <div>
          <span>${esc(section.section)}</span>
          <strong>${section.reviewed}/${section.total}</strong>
          <small>${section.observed} populated</small>
        </div>`,
    )
    .join('');
}

function renderField(session, item) {
  const entry = session.entries[item.id];
  const presentation = checklistPresentation(item, entry);
  const status = presentation.label;
  const sourcePage = item.source.page ? ` · page ${item.source.page}` : '';
  const fluid = entry?.fluid
    ? `<p>Reading: ${esc(entry.fluid.level || 'not stated')}; added ${esc(
        entry.fluid.added ?? 'not stated',
      )} ${esc(entry.fluid.unit)}</p>`
    : '';
  const aiSuggestion = entry?.result
    ? `<p>AI evidence suggestion (${esc(entry.result.result)}; checklist match: ${esc(
        entry.result.checklistMatch || 'not assessed',
      )}): ${esc(entry.result.explanation)}</p>`
    : '';
  const manualReview = entry?.aiReviewSkipped
    ? '<p>Photo AI review was skipped; the operator used manual evidence review.</p>'
    : '';
  const photos = photosFor(entry || {})
    .map(
      (photo, index) => `
        <div ${photo.frameId ? `id="photo-frame-${esc(photo.frameId)}"` : ''}>
          <img src="${esc(photo.image)}" loading="lazy" alt="Photo ${index + 1} for ${esc(item.title)}">
          <small>${
            photo.videoElapsedSeconds !== undefined
              ? `Video frame · ${elapsed(photo.videoElapsedSeconds)}`
              : `Photo ${index + 1}`
          }</small>
        </div>`,
    )
    .join('');
  const audioClips = (entry?.audioClips || [])
    .map((clip) => `<audio controls src="${esc(clip.audio)}"></audio>`)
    .join('');
  const dictationRefs = entry?.dictationRefs?.length
    ? `<p>Dictation references: ${esc(entry.dictationRefs.join(', '))}</p>`
    : '';
  const mappedEvidence = entry?.mappedEvidence?.length
    ? `<h4>Mapped voice evidence</h4><ul>${entry.mappedEvidence
        .map((evidence) => {
          const words = (evidence.words || [])
            .map((word) => `${word.word} (${word.start ?? '?'}–${word.end ?? '?'}s)`)
            .join(', ');
          return `<li><strong>${esc((evidence.disposition || 'draft').toUpperCase())}</strong> · ${esc(evidence.text)}${evidence.confidence ? ` · ${esc(Math.round(evidence.confidence * 100))}% mapping confidence` : ''}${evidence.audioSourceId ? ` · <a href="#audio-source-${esc(evidence.audioSourceId)}">Play source recording</a>` : ''}${words ? `<br><small>Matched words: ${esc(words)}</small>` : ''}</li>`;
        })
        .join('')}</ul>`
    : '';
  const visualEvidence = entry?.photoResults?.length
    ? `<h4>Mapped visual evidence</h4><ul>${entry.photoResults
        .map(
          (evidence) =>
            `<li><strong>${esc((evidence.condition || 'unknown').toUpperCase())}</strong> · ${esc([evidence.componentPosition, evidence.componentName].filter(Boolean).join(' · ') || item.title)} · ${esc(evidence.visualObservation || evidence.explanation || 'No visual detail returned')}${evidence.confidence ? ` · ${esc(Math.round(evidence.confidence * 100))}% component confidence` : ''}${evidence.frameId ? ` · <a href="#photo-frame-${esc(evidence.frameId)}">View source photo</a>` : ''}</li>`,
        )
        .join('')}</ul>`
    : '';
  const conflict = entry?.evidenceConflict
    ? `<p class="notice"><strong>Speech and visual disagree.</strong> ${esc(entry.conflictNote || entry.evidenceDecisionReason || 'Operator review required.')}</p>`
    : '';
  const confirmation = entry?.confirmed
    ? `<p><strong>Confirmed by:</strong> ${esc(entry.confirmedBy || 'operator')} · ${esc(entry.confirmedAt ? new Date(entry.confirmedAt).toLocaleString() : 'time unavailable')}</p>`
    : '';

  return `
    <article class="report-item">
      <div class="eyebrow">${esc(item.section)} · ${
        item.required ? 'REQUIRED' : 'OPTIONAL SUPERVISOR NOTE'
      }</div>
      <h3>${esc(item.title)}</h3>
      <p class="report-state"><span class="check-pill ${esc(presentation.state)}">${esc(presentation.code)}</span> ${esc(status)}</p>
      <p>${esc(entry?.claim || 'Unknown / not inspected')}</p>
      ${fluid}
      ${aiSuggestion}
      ${manualReview}
      <p class="muted">Source: ${esc(item.source.document)}${sourcePage}</p>
      <div class="report-photos">${photos}</div>
      ${audioClips}
      ${dictationRefs}
      ${mappedEvidence}
      ${visualEvidence}
      ${conflict}
      ${confirmation}
      <button class="text-button" data-item="${esc(item.id)}">Review / correct field →</button>
    </article>`;
}

function renderWholeInspectionClips(audioClips = []) {
  if (!audioClips.length) {
    return '<p>No whole-inspection recordings.</p>';
  }

  return audioClips
    .map(
      (clip, index) => `
        <article class="report-item" ${clip.id ? `id="audio-source-${esc(clip.id)}"` : ''}>
          <h3>Voice note ${index + 1}</h3>
          <p>${esc(clip.createdAt)} · batch ${esc(clip.batchId)}</p>
          <audio controls src="${esc(clip.audio)}"></audio>
          <p>${esc(clip.text || 'Transcript pending')}</p>
        </article>`,
    )
    .join('');
}

function renderWholeInspectionVideos(session) {
  const videos = session.walkthrough?.videos || [];
  if (!videos.length) return '<p>No full-session video was recorded.</p>';
  return videos
    .map(
      (video, index) => `<article class="report-item">
        <h3>Video ${index + 1} · ${Math.round(video.durationSeconds)} seconds</h3>
        <p>${esc(video.capturedAt)} · ${video.uploaded ? 'Saved on server' : 'Upload pending — return to the inspection and retry'}</p>
        <p><strong>Transcribed speech:</strong> ${esc(video.transcript || video.transcriptWarning || 'Not transcribed yet')}</p>
        ${video.uploaded ? `<video controls playsinline preload="none" style="width:100%;max-height:360px" src="${videoUrl(session.id, video.id)}"></video><a class="text-button" href="${videoUrl(session.id, video.id)}" download="inspection-${esc(session.id)}-${esc(video.id)}.${video.mimeType === 'video/mp4' ? 'mp4' : 'webm'}">Download video ${index + 1}</a>` : ''}
      </article>`,
    )
    .join('');
}

export function renderInspectionReport(machine, session, report) {
  const snapshots = session.walkthrough?.videoSnapshots || [];
  const bike = machine.captureMode === 'continuous';
  const review = session.walkthrough?.reviewSummary;
  const unresolvedVisual = snapshots.filter((frame) => frame.analysis?.unresolvedConcern);
  const bikeSummary = bike
    ? `<section class="report-item">
    <h2>AI walkaround review</h2>
    <p>${review ? `${esc(review.message || (review.status === 'incomplete' ? 'Review incomplete. Retry from the inspection.' : 'Captured evidence processed. Unseen components remain unknown.'))} Processed ${esc(review.framesReviewed || 0)} of ${esc(review.totalFrames || 0)} stills; filled ${esc(review.mappedStatements || 0)} spoken observations; ${esc(review.okCandidates || 0)} OK candidate(s); ${esc(review.serviceRequired || 0)} SR item(s); ${esc(review.unmappedStatements || 0)} statements need review. ${esc(review.error || '')}` : 'AI review has not run yet.'}</p>
    ${review?.transcriptionWarnings ? `<p class="notice">Speech could not be transcribed clearly in ${esc(review.transcriptionWarnings)} video segment(s). Compare the transcript with the recording and correct it before relying on the report.</p>` : ''}
    ${review?.mappingWarning ? `<p class="notice">AI speech mapping was unavailable and rule-based mapping was used: ${esc(review.mappingWarning)}</p>` : ''}
    ${review?.pendingVideoUploads ? `<p class="notice">${esc(review.pendingVideoUploads)} video segment(s) still need upload. The current report uses the microphone audio and images that were available.</p>` : ''}
    ${unresolvedVisual.length ? `<h3>Unassigned visual concerns</h3><ul>${unresolvedVisual.map((frame) => `<li>${esc(frame.analysis.unresolvedConcern)}${frame.analysis.location ? ` · ${esc(frame.analysis.location)}` : ''} · ${esc(Math.round(frame.elapsedSeconds || 0))}s</li>`).join('')}</ul><p class="small muted">These observations are retained for operator review but are not scored until assigned to a checklist item.</p>` : ''}
    <p>${esc(review?.unmappedStatements || 0)} spoken statements need assignment. The transcript is editable in the inspection. Visual AI cannot establish hidden defects or functional behavior such as brake force, lamp operation, or tire pressure.</p>
    <p><strong>Inspection status:</strong> ${report.complete ? 'complete operator-reviewed record.' : 'provisional. Confirm OK and SR rows; resolve drafts and uncertain findings before relying on the record.'}</p>
  </section>`
    : '';
  const criticalNotice = report.criticalFlags.length
    ? `<p class="notice">${esc(machine.sourceSafetyNote || 'Review critical concerns before operation. The score does not authorize operation.')}</p>`
    : '';
  const statusCounts = report.statusCounts || {
    confirmedOk: 0,
    serviceRequired: report.faults.length,
    draft: Math.max(0, report.observed - report.reviewed),
    uninspected: Math.max(0, report.required - report.observed),
  };
  const certificationReady = report.certificationReady ?? report.complete;

  return `
    <div class="report-header">
      <div class="eyebrow">FULL INSPECTION RECORD</div>
      <h1>${esc(machine.name)}</h1>
      <p>Asset ${esc(machine.assetId)} · Record ${esc(session.id)}</p>
      <p>${esc(session.checklistVersion)} · ${esc(session.startedAt)}</p>
    </div>
    <div class="report-actions">
      <button id="backToInspection" class="button secondary">Continue inspection</button>
      <button id="certifyReport" class="button primary" ${certificationReady && !session.certifiedAt ? '' : 'disabled'}>${session.certifiedAt ? 'Certified & saved' : certificationReady ? 'Certify & save' : report.complete ? 'Finish guided capture before certification' : 'Resolve drafts before certification'}</button>
      <button id="exportReport" class="button secondary">${machine.captureMode === 'continuous' ? 'Export JSON record' : 'Export evidence'}</button>
      <button id="printReport" class="button secondary">Print / PDF</button>
      <button id="deleteInspectionReport" class="button secondary">Delete inspection &amp; start fresh</button>
    </div>
    ${session.certifiedAt ? `<p class="notice"><strong>Certified by ${esc(session.certifiedBy || 'operator')}</strong> · ${esc(new Date(session.certifiedAt).toLocaleString())}</p>` : ''}
    <div class="workspace-views report-views" role="group" aria-label="Report views">
      <button type="button" data-report-view="summary" aria-pressed="true" aria-controls="reportSummaryPane">Summary</button>
      <button type="button" data-report-view="checklist" aria-pressed="false" aria-controls="reportChecklistPane">Checklist</button>
      <button type="button" data-report-view="faults" aria-pressed="false" aria-controls="reportFaultsPane">Faults <span>${report.faults.length}</span></button>
      <button type="button" data-report-view="evidence" aria-pressed="false" aria-controls="reportEvidencePane">Evidence</button>
    </div>
    <section id="reportSummaryPane" data-report-panel="summary">
    <section class="score-card">
      <div>
        <span class="eyebrow">FAULT SCORE · HIGHER IS WORSE</span>
        <strong>${report.faultScore === null ? '—' : esc(report.faultScore)}<small>/100</small></strong>
        <span>${esc(report.scoreStatus)}</span>
      </div>
      <div>
        <strong>${report.coverage}%</strong>
        <span>Required fields reviewed<br>${report.reviewed} / ${report.required}</span>
      </div>
    </section>
    <h2>Inspection summary</h2>
    <p>${esc(report.summary)}</p>
    <div class="inspection-status-counts" aria-label="Checklist status totals">
      <div class="status-ok"><strong>${esc(statusCounts.confirmedOk)}</strong><span>Confirmed OK</span></div>
      <div class="status-sr"><strong>${esc(statusCounts.serviceRequired)}</strong><span>Service required</span></div>
      <div class="status-draft"><strong>${esc(statusCounts.draft)}</strong><span>Draft / review</span></div>
      <div><strong>${esc(statusCounts.uninspected)}</strong><span>Uninspected</span></div>
    </div>
    ${statusCounts.draft || statusCounts.uninspected ? `<p class="notice"><strong>Incomplete items:</strong> ${esc(statusCounts.draft)} captured item(s) are still Draft and ${esc(statusCounts.uninspected)} required item(s) are uninspected. Resolve them before certification.</p>` : ''}
    ${criticalNotice}
    <h2>Section coverage</h2>
    <div class="section-coverage">${renderSectionCoverage(report.sections)}</div>
    ${renderGuide(report.guided)}
    <details class="score-explanation">
      <summary>How the fault score is calculated</summary>
      <p>${esc(report.scoreMeaning)}</p>
      <p>
        Policy ${esc(report.policy.version)}: highlighted / safety-critical checks weight ${esc(report.policy.weights?.highlighted)}, other scored checks weight ${esc(report.policy.weights?.standard)}. Minor / moderate / major / critical factors: ${['minor', 'moderate', 'major', 'critical'].map((s) => esc(report.policy.severity?.[s])).join(' / ')}.
        Score = 100 × weighted fault factors ÷ weights of observed checks. A highlighted or
        critical concern sets a minimum of ${esc(report.policy.criticalFloor)}. Administrative fields do not contribute.
        Multiple statements on one field count once. A low score with low coverage is not a
        complete assessment.
      </p>
    </details>
    <p class="notice">${esc(machine.sourceStatusPolicy || 'This record contains operator statements and does not authenticate approval or certify safe operation.')}</p>
    </section>
    <section id="reportChecklistPane" data-report-panel="checklist" hidden>
    <section class="readout-panel">
      <div class="readout-heading"><div><span class="eyebrow">FINAL OPERATOR REVIEW</span><h2>Checklist readout</h2></div><div><button id="readSummaryAloud" class="button primary">Read summary aloud</button><button id="stopSummaryReadout" class="button secondary">Stop</button></div></div>
      <p>Safety SR items appear first, followed by other SR items, Draft items and confirmed OK items. Tap any row to correct it.</p>
      <div class="readout-filters"><button id="readoutExceptionsOnly" class="button secondary">Show SR &amp; Draft only</button><button id="readoutShowAll" class="button secondary">Show all items</button></div>
      ${(report.readoutItems || []).some((item) => item.conflict) ? '<p class="notice">Speech and visual evidence conflict. This item remains a draft until the operator resolves it.</p>' : ''}
      <div class="summary-readout-list">${renderReadout(report.readoutItems || [])}</div>
      <details><summary>Verbal summary text</summary><pre class="verbal-summary-text">${esc(report.verbalSummaryText || report.readoutText || report.summary)}</pre></details>
    </section>
    <h2>Pending review · ${report.pendingStatements ?? 0}</h2><p>Review unmapped text changes and pending recordings in the inspection before completion.</p>
    ${renderUnassigned(session.walkthrough?.observations || [])}
    </section>
    <section id="reportFaultsPane" data-report-panel="faults" hidden>
    <h2>Fault list · ${report.faults.length}</h2>
    ${criticalNotice}
    ${renderFaults(session, report.faults)}
    </section>
    <section id="reportEvidencePane" data-report-panel="evidence" hidden>
    ${bikeSummary}
    ${renderTimeline(machine, snapshots)}
    ${bike ? '<details><summary>All checklist fields and evidence</summary>' : '<h2>All fields & evidence</h2>'}
    ${machine.items.map((item) => renderField(session, item)).join('')}
    ${bike ? '</details>' : ''}
    <h2>Whole-inspection recordings</h2>
    ${renderWholeInspectionClips(session.walkthrough?.audioClips || [])}
    <h2>Full inspection video</h2>
    ${renderWholeInspectionVideos(session)}
    </section>`;
}
