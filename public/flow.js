// Pure helpers shared by the mobile portal and regression tests.
export function machineFromQR(text, machines, origin) {
  const value = String(text || '').trim();
  const direct = machines.find((machine) => machine.id === value || machine.assetId === value);
  if (direct) return direct.id;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('QR not recognized. Scan a machine label made by this portal.');
  }
  if (
    url.origin !== origin ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error(
      'This QR belongs to another portal. Use its link in your phone camera or scan a label for this portal.',
    );
  }
  const id = url.pathname.startsWith('/inspect/')
    ? decodeURIComponent(url.pathname.slice(9))
    : url.searchParams.get('machine');
  if (!machines.some((machine) => machine.id === id))
    throw new Error('Unknown machine QR. Check the asset label before inspecting.');
  return id;
}

export function photosFor(entry) {
  return entry.photos?.length
    ? entry.photos
    : entry.image
      ? [
          {
            image: entry.image,
            photoInfo: entry.photoInfo,
            photoWarning: entry.photoWarning,
          },
        ]
      : [];
}

export function attachTimedFrame(session, itemId, frame) {
  if (!itemId || !frame?.image) return false;
  const entry = (session.entries[itemId] ||= {
    claim: '',
    photos: [],
    audioClips: [],
  });
  const walkthrough = (session.walkthrough ||= {
    text: '',
    observations: [],
    audioClips: [],
    videoSnapshots: [],
  });
  walkthrough.videoSnapshots ||= [];
  const saved = {
    ...frame,
    itemId,
    appliedItemId: itemId,
    selectedItemId: itemId,
  };
  walkthrough.videoSnapshots.push(saved);
  entry.photos = [
    ...photosFor(entry),
    {
      image: frame.image,
      frameId: frame.id,
      capturedAt: frame.capturedAt,
      photoInfo: 'Video timeline frame',
      videoElapsedSeconds: frame.elapsedSeconds,
    },
  ];
  // Legacy drafts may have entry.image; new drafts keep a single first-photo copy.
  delete entry.image;
  invalidate(entry);
  return true;
}

export function readyToConfirm(entry, item) {
  const added = entry.fluid?.added;
  const validQuantity =
    added == null ||
    (typeof added === 'number' && Number.isFinite(added) && added >= 0 && added <= 10000);
  return Boolean(
    entry.outcome !== 'unknown' &&
      combineEvidenceAssessment(item, entry).status !== 'unknown' &&
      !(entry.audioClips || []).some(clipNeedsReview) &&
      validQuantity &&
      entry.claim?.trim() &&
      (item?.photoRequired === false || photosFor(entry).length),
  );
}

export function combineEvidenceAssessment(item, entry = {}) {
  if (item?.type === 'administrative')
    return {
      status: 'recorded',
      conflict: false,
      severity: '',
      reason: 'Administrative value recorded.',
    };

  const claim = String(entry.claim || '')
    .toLowerCase()
    .replace(/\bdoesn't\b/g, 'does not')
    .replace(/\bdon't\b/g, 'do not')
    .replace(/\bcan't\b/g, 'can not')
    .replace(/\bisn't\b/g, 'is not')
    .replace(/\baren't\b/g, 'are not')
    .replace(/\bwasn't\b/g, 'was not')
    .replace(/\bweren't\b/g, 'were not');
  const cleanedClaim = claim
    .replace(
      /\b(?:no|without)\s+(?:(?:visible|any|signs of)\s+)*(?:tread (?:or belt )?separation|sidewall bulg(?:e|es|ing)|exposed (?:tire )?cords)(?:\s*(?:and|or)\s+(?:tread (?:or belt )?separation|sidewall bulg(?:e|es|ing)|exposed (?:tire )?cords))*\b/g,
      '',
    )
    .replace(
      /\b(?:no|without)\s+(?:(?:visible|new|any|signs of)\s+)*(?:leaks?|leakage|damage|cracks?|cuts?|punctures?|issues?|problems?|faults?|missing|broken|loose|wear|worn|corrosion|rust|defects?)(?:\s*(?:and|or)\s+(?:(?:visible|new|any|signs of)\s+)*(?:leaks?|leakage|damage|cracks?|cuts?|punctures?|issues?|problems?|faults?|missing|broken|loose|wear|worn|corrosion|rust|defects?))*\b/g,
      '',
    )
    .replace(
      /\bnot\s+(?:leaking|cracked|cut|punctured|damaged|broken|loose|missing|low|empty|dirty|worn|bald|spongy|frayed|corroded|flickering|dim|sticking|binding|good|fine|normal)\b/g,
      '',
    )
    .replace(/\blow[- ]beam\b/g, 'dipped beam');
  const speechUnknown =
    /\b(?:not checked|not inspected|unable(?!\s+to\s+(?:steer|stop|brake))|could not(?!\s+(?:steer|stop|brake))|cannot(?!\s+(?:steer|stop|brake))|can not(?!\s+(?:steer|stop|brake))|uncertain|unsure|not sure|maybe|possibly|not tested|not yet)\b/.test(
      claim,
    );
  const explicitSpeechFault =
    entry.speechReportedIssue === true ||
    (entry.speechReportedIssue == null &&
      Boolean(entry.reportedIssue || entry.outcome === 'fault'));
  const speechFaultText =
    /\b(?:leaks?|leaking|dripping|seeping|cracks?|cracked|cuts?|punctured|torn|scratched|damaged|broken|missing|loose|low|empty|faulty|failed|failure|defective|unsafe|spongy|bald|frayed|corroded|flickering|binding|sticking|cannot (?:steer|stop|brake)|can not (?:steer|stop|brake)|could not (?:steer|stop|brake)|unable to (?:steer|stop|brake)|(?:does|do) not work|not working|not functioning|fire risk)\b/.test(
      cleanedClaim,
    ) ||
    /\b(?:bad|poor|abnormal|not normal|not (?:in|within) (?:the )?(?:range|limits|spec)|out of range|outside (?:the )?(?:range|limits)|(?:below|above) (?:the )?(?:minimum|maximum|limit|range)|(?:does|do|is|are) not (?:look|seem|appear) (?:good|normal))\b/.test(
      claim,
    );
  const speechFault = Boolean(
    explicitSpeechFault ||
      (!speechUnknown &&
        ((entry.evidenceDisposition === 'sr' && entry.speechReportedIssue !== false) ||
          speechFaultText)),
  );
  const positiveClaim = claim.replace(
    /\bnot\s+(?:good|fine|normal|perfect|excellent|serviceable|intact|secure|clean|clear|full|working|operational|functioning)\b/g,
    '',
  );
  const speechPositive =
    /\b(?:good|ok|okay|fine|normal(?:ly)?|perfect(?: condition)?|excellent|serviceable|intact|secure|secured|clean|full|work(?:s|ing)?|operational|functions?|functioning|within range|within normal range|within normal limits|within limits|within spec|between marks|at the full mark|no issues?|no concerns?|no problems?|no faults?|no damage|no visible defects|no signs of wear|no signs of damage|no corrosion|no rust|nothing to report|all good|all clear|checked and good|checked and clear|looks? good|appears? good|no (?:visible )?(?:cuts?|punctures?)|no (?:visible )?leaks?)\b/.test(
      positiveClaim,
    ) || /\bnot\s+(?:leaking|cracked|damaged|worn|loose)\b/.test(claim);
  const visualRows = entry.photoResults?.length
    ? entry.photoResults
    : entry.result && typeof entry.result === 'object'
      ? [entry.result]
      : [];
  const concerns = visualRows.filter(
    (row) =>
      row.adequate !== false &&
      row.relevant !== false &&
      (row.possibleFault || row.unresolvedConcern || row.condition === 'concern'),
  );
  const ranks = { minor: 1, moderate: 2, major: 3, critical: 4 };
  const criticalSpeech =
    /\b(?:unsafe|fire risk|brake failure|brakes (?:failed|do not work)|(?:cannot|can not|could not) (?:steer|stop|brake)|unable to (?:steer|stop|brake)|tread (?:or belt )?separation|sidewall bulg(?:e|es|ing)|exposed (?:tire )?cords)\b/.test(
      cleanedClaim,
    );
  const severities = [
    entry.severity,
    entry.speechSeverity,
    criticalSpeech ? 'critical' : '',
    ...concerns.map((row) => row.severitySuggestion),
  ].filter((value) => ranks[value]);
  const worstSeverity = severities.sort((a, b) => ranks[b] - ranks[a])[0] || '';
  const uncertain = visualRows.some(
    (row) =>
      row.adequate === false ||
      ['unclear', 'partial', 'conflict'].includes(row.checklistMatch) ||
      ['mismatch', 'unable_to_verify'].includes(row.result) ||
      row.condition === 'unknown',
  );

  if (speechFault || (!speechUnknown && criticalSpeech))
    return {
      status: 'sr',
      conflict:
        entry.visualConflictResolution !== 'sr' &&
        concerns.some((row) => row.checklistMatch === 'conflict'),
      severity: worstSeverity,
      reason: 'The operator reported a concern; visual evidence cannot dismiss it.',
    };
  if (concerns.length && speechPositive && entry.visualConflictResolution === 'ok')
    return {
      status: 'ok',
      conflict: false,
      severity: '',
      reason:
        'The operator resolved the speech and visual conflict as OK; the visual concern remains attached.',
    };
  if (concerns.length && speechPositive)
    return {
      status: 'draft',
      conflict: true,
      severity: worstSeverity,
      reason: 'Speech and visual evidence disagree. Review both before deciding.',
    };
  if (concerns.length)
    return {
      status: 'sr',
      conflict: false,
      severity: worstSeverity,
      reason: 'Visual evidence suggests a concern; operator review is required.',
    };
  if (speechUnknown)
    return {
      status: 'unknown',
      conflict: false,
      severity: '',
      reason: 'The operator said this check was not completed or could not be determined.',
    };
  if (speechPositive && (!visualRows.length || !uncertain))
    return {
      status: 'ok',
      conflict: false,
      severity: '',
      reason: 'The operator described an acceptable condition.',
    };
  return {
    status: 'draft',
    conflict: false,
    severity: '',
    reason: visualRows.length
      ? 'The visual evidence is inconclusive; operator review is required.'
      : 'The speech does not clearly describe an acceptable condition or a concern.',
  };
}

// One explicit next action for the fixed phone toolbar. AI review remains
// advisory; the operator can choose manual review when it is unavailable.
export function nextInspectionStep(entry, item, aiConfigured) {
  if (entry.confirmed)
    return {
      kind: 'save',
      label: 'Next check',
      hint: 'This check is already saved.',
    };
  if (!entry.claim?.trim())
    return {
      kind: 'text',
      label: 'Review transcript',
      hint: 'Check or enter what you observed.',
    };
  if ((entry.audioClips || []).some(clipNeedsReview))
    return {
      kind: 'audio',
      label: 'Review recording',
      hint: 'Listen, retry, or enter the missing words.',
    };
  if (entry.outcome === 'unknown')
    return {
      kind: 'outcome',
      label: 'Choose check result',
      hint: 'Uncertain checks stay incomplete.',
    };
  if (combineEvidenceAssessment(item, entry).status === 'unknown')
    return {
      kind: 'outcome',
      label: 'Choose check result',
      hint: 'This statement says the check is uncertain. Resolve it or keep the item incomplete.',
    };
  const added = entry.fluid?.added;
  if (
    added != null &&
    (typeof added !== 'number' || !Number.isFinite(added) || added < 0 || added > 10000)
  )
    return {
      kind: 'fluid',
      label: 'Correct fluid quantity',
      hint: 'Enter a valid amount or leave it blank.',
    };
  if (item?.photoRequired !== false && !photosFor(entry).length)
    return {
      kind: 'photo',
      label: 'Add a photo',
      hint: 'This check needs a clear photo.',
    };
  if (
    aiConfigured &&
    item?.type === 'visual' &&
    photosFor(entry).length &&
    !entry.result &&
    !entry.aiReviewSkipped
  )
    return {
      kind: 'ai',
      label: 'Review photo with AI',
      hint: 'Compare the photo and statement, or choose manual review.',
    };
  if (combineEvidenceAssessment(item, entry).conflict)
    return {
      kind: 'conflict',
      label: 'Resolve evidence conflict',
      hint: 'Choose whether the visual concern is resolved or mark this field service required.',
    };
  return {
    kind: 'save',
    label: 'I reviewed · save & next',
    hint: 'Save this reviewed check and move forward.',
  };
}

export function clipNeedsReview(clip) {
  return (
    !clip.reviewed && (!clip.transcribed || clip.transcriptApplied === false || clip.requiresReview)
  );
}

export function noteNeedsMapping(note) {
  return Boolean(
    note.text?.trim() &&
      (note.text !== note.mappedText || (note.section || '') !== (note.mappedSection || '')),
  );
}

export function invalidate(entry) {
  entry.confirmed = false;
  entry.confirmedAt = null;
  delete entry.visualConflictResolution;
  entry.result = null;
  entry.photoResults = null;
  entry.aiReviewClaim = null;
  entry.aiReviewSkipped = false;
  entry.aiReviewSkippedAt = null;
}

export async function imageSha256(dataUrl) {
  if (!/^data:image\/[^;]+;base64,/.test(dataUrl)) throw new Error('Invalid photo data.');
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Retain only a contiguous prefix whose statement, checklist row and photo bytes still match.
export function reviewResumeIndex(entry, photoHashes, itemId) {
  if (
    entry.aiReviewClaim !== entry.claim ||
    !Array.isArray(entry.photoResults) ||
    !Array.isArray(photoHashes)
  )
    return 0;
  let index = 0;
  while (index < photoHashes.length && index < entry.photoResults.length) {
    const result = entry.photoResults[index];
    if (
      result?.checklistItemId !== itemId ||
      result.imageSha256 !== photoHashes[index] ||
      !['supports', 'mismatch', 'unable_to_verify'].includes(result.result)
    )
      break;
    index++;
  }
  return index;
}

export function appendTranscript(entry, clip, result, limit = 4000) {
  // A retry must never append the same transcript twice.
  if (clip.transcribed) return;
  Object.assign(clip, result, { transcribed: true });
  if (clip.baseClaim !== undefined) {
    // Replace this recording's provisional text; never append it a second time.
    // If an operator edited a failed transcript before retry, preserve that edit.
    const canReplace = entry.claim === clip.previewClaim || entry.claim === clip.baseClaim;
    const combined = [clip.baseClaim.trim(), result.text].filter(Boolean).join(' ');
    clip.transcriptApplied = canReplace && combined.length <= limit;
    if (clip.transcriptApplied) entry.claim = combined;
    if (combined.length > limit)
      clip.reviewReason = `Transcript exceeds this note’s ${limit}-character limit. Full text is retained with the recording.`;
  } else {
    const combined = [entry.claim?.trim(), result.text].filter(Boolean).join(' ');
    clip.transcriptApplied = combined.length <= limit;
    if (clip.transcriptApplied) entry.claim = combined;
    else
      clip.reviewReason = `Transcript exceeds this note’s ${limit}-character limit. Full text is retained with the recording.`;
  }
  if (!clip.transcriptApplied)
    clip.reviewReason ||=
      'Existing text was edited. Review the retained transcript before applying it manually.';
  invalidate(entry);
}

export function editTranscript(entry, clip, value, limit = 4000) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text)
    throw new Error('Transcript cannot be blank. Delete the recording if it is not useful.');
  if (text.length > 12000) throw new Error('Transcript cannot exceed 12,000 characters.');

  const previousText = (clip.text || '').trim();
  if (text === previousText) return { changed: false, applied: clip.transcriptApplied !== false };

  (clip.corrections ||= []).push({
    before: previousText,
    after: text,
    editedAt: new Date().toISOString(),
    model: clip.model || null,
  });

  clip.text = text;
  clip.editedAt = new Date().toISOString();
  if (clip.transcriptApplied && previousText) {
    const claim = entry.claim || '';
    const start = claim.indexOf(previousText);
    const next = start < 0 ? -1 : claim.indexOf(previousText, start + previousText.length);
    const updatedClaim =
      start >= 0 && next < 0
        ? claim.slice(0, start) + text + claim.slice(start + previousText.length)
        : '';
    if (updatedClaim && updatedClaim.length <= limit) {
      entry.claim = updatedClaim;
      delete entry.autoGenerated;
      clip.reviewed = true;
      clip.reviewReason = '';
      invalidate(entry);
      return { changed: true, applied: true };
    }
    clip.transcriptApplied = false;
    clip.reviewed = false;
    clip.reviewReason =
      'Transcript edit saved, but the observation could not be updated safely. Edit the observation manually and review this recording.';
  } else {
    clip.reviewed = false;
    clip.reviewReason ||=
      'Review this edited transcript and enter it in the observation if needed.';
  }
  invalidate(entry);
  return { changed: true, applied: false };
}

export function combineChecks(results) {
  const priority = { supports: 0, unable_to_verify: 1, mismatch: 2 };
  const worst = results.reduce((a, b) => (priority[b.result] > priority[a.result] ? b : a));
  const matchPriority = { consistent: 0, unclear: 1, partial: 2, conflict: 3 };
  const checklistMatch = results
    .map((result) => result.checklistMatch)
    .filter((value) => typeof value === 'string' && Object.hasOwn(matchPriority, value))
    .reduce((a, b) => (matchPriority[b] > matchPriority[a] ? b : a), 'consistent');
  const joined = (field) =>
    results
      .map((r, i) => (r[field] ? `Photo ${i + 1}: ${r[field]}` : ''))
      .filter(Boolean)
      .join('\n');
  return {
    ...worst,
    ...(results.some((result) => result.checklistMatch) ? { checklistMatch } : {}),
    visualObservation: joined('visualObservation'),
    limitations: joined('limitations'),
    possibleFault: joined('possibleFault'),
    location: joined('location'),
    explanation: joined('explanation'),
    nextAction: joined('nextAction'),
    evidenceCount: results.length,
  };
}
