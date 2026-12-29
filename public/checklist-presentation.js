import { combineEvidenceAssessment } from './flow.js';

function photoCount(entry = {}) {
  return (entry.photos || []).length + (entry.image ? 1 : 0);
}

export function checklistPresentation(item, entry = {}) {
  const decision = combineEvidenceAssessment(item, entry);
  const issue = decision.status === 'sr';
  const hasDraft = Boolean(
    entry.claim?.trim() ||
      photoCount(entry) ||
      entry.audioClips?.length ||
      entry.fluid?.level ||
      (entry.fluid?.added !== null && entry.fluid?.added !== undefined),
  );
  let state = 'empty';
  let code = '—';
  let symbol = '';
  let label = 'Not started';

  if (issue) {
    state = 'sr';
    code = 'SR';
    symbol = '!';
    label = entry.confirmed ? 'Service required' : 'Concern · review';
  } else if (entry.outcome === 'unknown' || decision.status === 'unknown') {
    state = 'unknown';
    code = '?';
    symbol = '?';
    label = entry.confirmed ? 'Confirmed uncertain' : 'Uncertain · review';
  } else if (decision.conflict) {
    state = 'draft';
    code = 'DRAFT';
    symbol = '•';
    label = 'Evidence conflict · review';
  } else if (entry.confirmed) {
    state = 'ok';
    code = item.type === 'administrative' ? 'REC' : 'OK';
    symbol = '✓';
    label = item.type === 'administrative' ? 'Confirmed recorded' : 'Confirmed OK';
  } else if (decision.status === 'ok') {
    state = 'ok-candidate';
    code = 'OK';
    symbol = '✓';
    label = 'OK stated · confirm';
  } else if (entry.evidenceDisposition === 'recorded') {
    state = 'recorded-candidate';
    code = 'REC';
    symbol = '✓';
    label = 'Recorded · confirm';
  } else if (hasDraft || decision.conflict) {
    state = 'draft';
    code = 'DRAFT';
    symbol = '•';
    label = 'Draft · needs review';
  }

  const sources = [];
  if (entry.dictationRefs?.length || entry.audioClips?.length) sources.push('🎙');
  if (photoCount(entry)) sources.push('📷');
  if (entry.result || entry.photoResults?.length) sources.push('✦');

  return {
    state,
    code,
    symbol,
    label,
    severity: issue
      ? decision.severity || entry.severity || (item.critical ? 'major' : 'moderate')
      : decision.conflict
        ? decision.severity
        : '',
    safety: Boolean(item.critical || item.sourceHighlighted),
    sources: sources.join(' '),
  };
}
