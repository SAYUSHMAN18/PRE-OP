// Align a still with words spoken near its capture time, not a manually selected checklist row.
export function narrationNearFrame(frame, sources) {
  const captured = Date.parse(frame.capturedAt);
  if (!Number.isFinite(captured)) return '';
  const near = [];
  for (const clip of sources) {
    if (clip.editedAt) continue;
    const start = Date.parse(clip.capturedAt);
    if (!Number.isFinite(start)) continue;
    const offset = (captured - start) / 1000;
    for (const segment of clip.segments || []) {
      if (segment.start > offset + 7 || segment.end < offset - 7 || !segment.text?.trim()) continue;
      near.push({
        time: start + segment.start * 1000,
        distance: Math.max(0, segment.start - offset, offset - segment.end),
        text: segment.text.trim(),
      });
    }
  }
  const selected = near.some((segment) => segment.distance <= 1.5)
    ? near.filter((segment) => segment.distance <= 1.5)
    : near.sort((a, b) => a.distance - b.distance).slice(0, 1);
  return [...new Set(selected.sort((a, b) => a.time - b.time).map((segment) => segment.text))]
    .join(' ')
    .slice(0, 1000);
}

export function bikeReviewCounts(snapshots) {
  return {
    total: snapshots.length,
    reviewed: snapshots.filter((frame) => frame.analysis).length,
    assigned: snapshots.filter(
      (frame) =>
        frame.analysis?.checklistItemId &&
        frame.analysis.adequate !== false &&
        (!frame.timedForItemId || frame.timedForItemId === frame.analysis.checklistItemId),
    ).length,
    concerns: snapshots.filter(
      (frame) => frame.analysis?.possibleFault || frame.analysis?.unresolvedConcern,
    ).length,
  };
}

function wordTokens(value) {
  return (
    String(value || '')
      .toLocaleLowerCase()
      .match(/[a-z0-9]+(?:'[a-z0-9]+)?/g) || []
  );
}

export function wordsForStatement(source, statement) {
  const words = source?.words;
  const expected = wordTokens(statement);
  if (!Array.isArray(words) || !expected.length || expected.length > 200) return [];

  const actual = words.map((word) => wordTokens(word?.word)[0] || '');
  for (let start = 0; start <= actual.length - expected.length; start++) {
    if (expected.every((word, offset) => actual[start + offset] === word)) {
      const matched = words.slice(start, start + expected.length);
      if (
        matched.some(
          (word) =>
            typeof word?.word !== 'string' ||
            typeof word.start !== 'number' ||
            typeof word.end !== 'number' ||
            typeof word.probability !== 'number',
        )
      )
        return [];
      return matched.map((word) => ({
        word: word.word,
        start: word.start,
        end: word.end,
        probability: word.probability,
        needsReview: Boolean(word.needsReview),
      }));
    }
  }
  return [];
}

export function finalAudioSources(walkthrough) {
  return (walkthrough.audioClips || [])
    .filter((clip) => clip.transcribed && clip.text?.trim())
    .map((clip) => ({
      ...clip,
      capturedAt:
        clip.capturedAt ||
        (Number.isFinite(Date.parse(clip.createdAt))
          ? new Date(Date.parse(clip.createdAt) - (clip.durationSeconds || 0) * 1000).toISOString()
          : ''),
      source: 'microphone',
    }));
}

export function audioCoversVideo(video, audio) {
  const start = Date.parse(video.capturedAt),
    end = start + video.durationSeconds * 1000;
  const ranges = audio
    .map((clip) => [
      Math.max(start, Date.parse(clip.capturedAt)),
      Math.min(end, Date.parse(clip.capturedAt) + clip.durationSeconds * 1000),
    ])
    .filter(([a, b]) => Number.isFinite(a) && b > a)
    .sort((a, b) => a[0] - b[0]);
  let covered = 0,
    cursor = start;
  for (const [a, b] of ranges) {
    covered += Math.max(0, b - Math.max(a, cursor));
    cursor = Math.max(cursor, b);
  }
  return end > start && covered / (end - start) >= 0.97;
}

export function speechSources(walkthrough) {
  const audio = finalAudioSources(walkthrough);
  const extra = [];
  for (const video of walkthrough.videos || []) {
    if (audioCoversVideo(video, audio) || !video.transcript?.trim()) continue;
    const start = Date.parse(video.capturedAt);
    const segments = (video.segments || []).filter((s) => {
      const midpoint = start + ((s.start + s.end) / 2) * 1000;
      return !audio.some(
        (a) =>
          midpoint >= Date.parse(a.capturedAt) &&
          midpoint <= Date.parse(a.capturedAt) + a.durationSeconds * 1000,
      );
    });
    const text = video.segments?.length
      ? segments.map((s) => s.text).join(' ')
      : audio.length
        ? ''
        : video.transcript;
    if (text.trim()) extra.push({ ...video, text, segments, source: 'video-fallback' });
  }
  return [...audio, ...extra].sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
}

const escapeText = (value) =>
  String(value || '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export function highlightedTranscript(clip) {
  if (!clip.words?.length || clip.editedAt) return escapeText(clip.text || 'Transcript pending');
  return clip.words
    .map((word) =>
      word.needsReview
        ? `<mark title="Check this word against the original recording">${escapeText(word.word)}</mark>`
        : escapeText(word.word),
    )
    .join(' ');
}

export function captureDiagnostics(clip) {
  const q = clip.audioQuality || clip.failureDiagnostics?.audioQuality;
  if (!q) return '';
  const rejected = clip.rejectedSegments || clip.failureDiagnostics?.rejectedSegments || [];
  return `${q.sourceSampleRate || '?'} Hz ${q.sourceCodec || ''} → 16 kHz mono · ${q.rmsDbfs} dBFS · ${(100 * q.clippingRatio).toFixed(1)}% clipped · ${(100 * q.quietFrameRatio).toFixed(0)}% quiet frames. ${(q.warnings || []).join(' ')} ${rejected.length ? `${rejected.length} questionable speech segment(s) excluded. Listen to the entire recording and restore any real speech in the transcript.` : ''}`;
}

export function exposureWarning(rgba) {
  let dark = 0,
    bright = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const level = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    if (level < 20) dark++;
    if (level > 245) bright++;
  }
  const count = rgba.length / 4;
  return count && dark / count > 0.85
    ? 'Image is too dark — add light and take another snapshot.'
    : count && bright / count > 0.85
      ? 'Image has strong glare — change the angle and take another snapshot.'
      : '';
}

export function focusWarning(rgba, width, height) {
  if (!width || !height || rgba.length < width * height * 4) return '';
  const step = Math.max(2, Math.floor(Math.min(width, height) / 180));
  let count = 0,
    total = 0,
    squared = 0;
  const gray = (x, y) => {
    const at = (y * width + x) * 4;
    return 0.299 * rgba[at] + 0.587 * rgba[at + 1] + 0.114 * rgba[at + 2];
  };
  for (let y = step; y < height - step; y += step) {
    for (let x = step; x < width - step; x += step) {
      const laplacian =
        4 * gray(x, y) -
        gray(x - step, y) -
        gray(x + step, y) -
        gray(x, y - step) -
        gray(x, y + step);
      total += laplacian;
      squared += laplacian * laplacian;
      count++;
    }
  }
  const variance = count ? squared / count - (total / count) ** 2 : 0;
  return variance < 18
    ? 'Image may be blurry or lacks detail — hold still, move closer and take another snapshot.'
    : '';
}
