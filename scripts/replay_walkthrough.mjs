// Exercise the same client-side review and confirmation flow used by the operator.
import { readFileSync } from 'node:fs';
import { Walkthrough, confirmReviewedEntries } from '../public/walkthrough.js';

const { base, machine, session } = JSON.parse(readFileSync(0, 'utf8'));
const elements = new Map();
const errors = [];
const calls = [];
const walkthrough = Object.create(Walkthrough.prototype);
Object.assign(walkthrough, {
  uploadingVideos: new Set(),
  sync() {},
  renderSnapshots() {},
  renderResults() {},
  el(id) {
    if (!elements.has(id)) elements.set(id, { value: 'en', classList: { toggle() {} } });
    return elements.get(id);
  },
  o: {
    context: () => ({ machine, session }),
    error: (message) => {
      if (message) errors.push(message);
    },
    save() {},
    changed() {},
    photoBusy: () => false,
    async api(path, body) {
      calls.push(path);
      const response = await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(175_000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(`${path}: ${result.error || response.status}`);
      return result;
    },
  },
});

await walkthrough.reviewBike();
const confirmation = session.walkthrough.speechNeedsReview
  ? null
  : confirmReviewedEntries(machine, session);
process.stdout.write(JSON.stringify({ session, confirmation, errors, calls }));
