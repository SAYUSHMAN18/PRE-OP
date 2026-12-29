export function activeStage(plan, guide) {
  return plan?.stages.find((stage) => stage.id === (guide?.stageId || 'identity'));
}

export function stageSnapshot(snapshots, stageId) {
  for (let index = (snapshots?.length || 0) - 1; index >= 0; index--) {
    const frame = snapshots[index];
    if (frame.guidedStageId === stageId && !frame.captureWarning) return frame;
  }
  return undefined;
}

export class InspectionGuide {
  constructor(container, context, save, tell) {
    this.container = container;
    this.context = context;
    this.save = save;
    this.tell = tell;
    container.innerHTML = `
      <div class="eyebrow">GUIDED LOADER CAPTURE</div>
      <h3 data-guide-title></h3>
      <p data-guide-cue class="small"></p>
      <form data-guide-identity>
        <p data-guide-asset class="small"></p>
        <label>Operator name<input name="operatorName" autocomplete="name" maxlength="100" required></label>
        <label>Designation<input name="designation" autocomplete="organization-title" maxlength="100" required></label>
        <p class="small muted">Identity is self-declared. Keep badges, faces and bystanders out of walkaround footage. Configured vision review sends selected images and nearby inspection speech to Gemini.</p>
        <button class="button secondary">Confirm identity</button>
      </form>
      <div data-guide-controls hidden>
        <p data-guide-status class="small" aria-live="polite"></p>
        <div class="voice-camera-row">
          <button type="button" class="button secondary" data-guide-next>Next stage →</button>
          <button type="button" class="button secondary" data-guide-defer>Defer…</button>
        </div>
        <form data-guide-deferral hidden>
          <label>Reason for deferral<input name="reason" maxlength="500" required></label>
          <button class="button secondary">Save reason &amp; continue</button>
        </form>
      </div>
      <details><summary>Capture route</summary><ol data-guide-route></ol></details>
      <p class="small muted">Stage markers track capture. Checklist findings still need operator review. Follow your approved site procedure.</p>`;
    this.identity = container.querySelector('[data-guide-identity]');
    this.deferral = container.querySelector('[data-guide-deferral]');
    this.next = container.querySelector('[data-guide-next]');
    this.identity.onsubmit = (event) => {
      event.preventDefault();
      const data = new FormData(this.identity);
      const name = data.get('operatorName').trim();
      const designation = data.get('designation').trim();
      if (!name || !designation) return this.tell('Enter your name and designation.');
      this.checkpoint('captured', '', { name, designation, declaredAt: new Date().toISOString() });
    };
    this.next.onclick = () => this.checkpoint('captured');
    container.querySelector('[data-guide-defer]').onclick = () => {
      this.deferral.hidden = !this.deferral.hidden;
      if (!this.deferral.hidden) this.deferral.elements.reason.focus();
    };
    this.deferral.onsubmit = (event) => {
      event.preventDefault();
      const reason = this.deferral.elements.reason.value.trim();
      if (!reason) return this.tell('Enter a reason for deferring this stage.');
      this.checkpoint('deferred', reason);
    };
  }

  checkpoint(status, reason = '', identity) {
    const { machine, session } = this.context();
    const plan = machine.guidedPlan;
    if (!plan || session.certifiedAt) return;
    const guide = (session.guided ||= {
      version: plan.version,
      stageId: 'identity',
      checkpoints: {},
    });
    const stage = activeStage(plan, guide);
    if (guide.checkpoints[stage.id]) return;
    if (stage.id === 'identity' && !identity) return;
    const marker = { status, reason, markedAt: new Date().toISOString() };
    if (stage.id !== 'identity' && status === 'captured') {
      const frame = stageSnapshot(session.walkthrough?.videoSnapshots, stage.id);
      if (!frame) return this.tell('Capture a clear snapshot before continuing.');
      marker.frameId = frame.id;
    }
    if (identity) guide.identity = identity;
    guide.checkpoints[stage.id] = marker;
    const next = plan.stages[plan.stages.indexOf(stage) + 1];
    if (next) guide.stageId = next.id;
    this.deferral.hidden = true;
    this.deferral.reset();
    delete session.computedReport;
    this.save();
    this.render();
  }

  render() {
    const { machine, session } = this.context();
    const plan = machine?.guidedPlan;
    this.container.hidden = !plan;
    if (!plan) return;
    if (this.inspectionId !== session.id) {
      this.inspectionId = session.id;
      this.identity.reset();
      this.deferral.reset();
      this.deferral.hidden = true;
    }
    const guide = session.guided;
    const stage = activeStage(plan, guide);
    const complete = Boolean(guide?.checkpoints[stage.id]);
    const isIdentity = stage.id === 'identity';
    this.container.querySelector('[data-guide-title]').textContent = complete
      ? 'Capture route recorded'
      : stage.title;
    this.container.querySelector('[data-guide-cue]').textContent = complete
      ? 'Review checklist coverage and deferred stages in the report.'
      : stage.cue;
    this.container.querySelector('[data-guide-asset]').textContent =
      `${machine.name} · ${machine.assetId}`;
    this.identity.hidden = !isIdentity || Boolean(session.certifiedAt);
    this.container.querySelector('[data-guide-controls]').hidden =
      isIdentity || complete || Boolean(session.certifiedAt);
    const hasSnapshot = stageSnapshot(session.walkthrough?.videoSnapshots, stage.id);
    this.next.disabled = !hasSnapshot;
    this.next.textContent = stage.id === 'close' ? 'Finish capture route' : 'Next stage →';
    this.container.querySelector('[data-guide-status]').textContent = hasSnapshot
      ? 'Stage snapshot captured. You can advance while recording.'
      : 'Capture a clear snapshot for this stage, or record a reason to defer.';
    const route = this.container.querySelector('[data-guide-route]');
    route.replaceChildren(
      ...plan.stages.map((item) => {
        const row = document.createElement('li');
        const marker = guide?.checkpoints[item.id];
        row.textContent = `${item.title} · ${marker ? marker.status + (marker.reason ? ' · ' + marker.reason : '') : item === stage ? 'current' : 'pending'}`;
        return row;
      }),
    );
  }
}
