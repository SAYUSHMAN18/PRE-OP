// One in-flight save and one newest pending snapshot per inspection.
// Revision conflicts retain the phone draft and stop automatic overwrites.
export class RevisionSync {
  constructor(send) {
    this.send = send;
    this.pending = new Map();
    this.revisions = new Map();
    this.conflicts = new Map();
    this.running = false;
  }

  enqueue(snapshot) {
    if (this.conflicts.has(snapshot.id)) return Promise.reject(this.conflicts.get(snapshot.id));
    return new Promise((resolve, reject) => {
      const previous = this.pending.get(snapshot.id);
      this.pending.set(snapshot.id, {
        snapshot: structuredClone(snapshot),
        waiters: [...(previous?.waiters || []), { resolve, reject }],
      });
      this.drain();
    });
  }

  async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.size) {
        const [id, work] = this.pending.entries().next().value;
        this.pending.delete(id);
        try {
          if (this.conflicts.has(id)) throw this.conflicts.get(id);
          const snapshot = work.snapshot;
          snapshot.serverRevision = this.revisions.get(id) ?? snapshot.serverRevision ?? 0;
          const result = await this.send(snapshot);
          this.revisions.set(id, result.serverRevision);
          for (const waiter of work.waiters) waiter.resolve(result);
        } catch (error) {
          if (error.code === 'revision_conflict') this.conflicts.set(id, error);
          for (const waiter of work.waiters) waiter.reject(error);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
