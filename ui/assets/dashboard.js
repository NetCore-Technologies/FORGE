(() => {
  'use strict';

  const el = (id) => document.getElementById(id);
  const toast = el('toast');
  let activityEvents = [];
  let languageInventory = [];
  let latestPlan = [];
  let refreshInFlight = false;
  let refreshPending = false;
  let activeRunId = null;
  let runPollTimer = null;
  let runPollInFlight = false;

  function notify(message) {
    toast.textContent = message;
    toast.classList.add('show');
    window.clearTimeout(notify.timeout);
    notify.timeout = window.setTimeout(() => toast.classList.remove('show'), 2200);
  }

  function node(tag, cls, text) {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text !== undefined) item.textContent = String(text);
    return item;
  }

  function formatTime(value) {
    if (!value) return 'Time unavailable';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
  }

  async function copyText(value, successMessage) {
    try {
      await navigator.clipboard.writeText(value);
      notify(successMessage || 'Copied to clipboard');
      return true;
    } catch {
      notify('Clipboard unavailable; select and copy the displayed text');
      return false;
    }
  }

  function renderChecks(checks) {
    const root = el('checks');
    root.replaceChildren();
    checks.forEach((check) => {
      const row = node('div', 'check');
      const passed = check.status === 'ready';
      row.append(node('i', passed ? '' : 'warn', passed ? '✓' : '!'));
      row.append(node('span', '', check.name));
      const small = node('small', '', check.path || check.detail || '');
      small.title = check.path || check.detail || '';
      row.append(small);
      root.append(row);
    });
  }

  function languageCategory(name) {
    if (/^(CSS|HTML|JavaScript|TypeScript)$/.test(name)) return 'web';
    if (/^(SQL)$/.test(name)) return 'data';
    if (name === 'Other') return 'other';
    if (/^(Python|Shell|Ruby|PHP)$/.test(name)) return 'scripting';
    return 'compiled';
  }

  function filterToolchains() {
    const root = el('toolchains');
    const query = el('language-search').value.trim().toLowerCase();
    const group = el('language-group').value;
    const filtered = languageInventory.filter((name) => {
      const matchesQuery = !query || name.toLowerCase().includes(query);
      const matchesGroup = group === 'all' || languageCategory(name) === group;
      return matchesQuery && matchesGroup;
    });
    root.replaceChildren();
    if (!filtered.length) {
      root.append(node('p', 'empty-state', languageInventory.length
        ? 'No languages match these filters. Reset the search to see the full inventory.'
        : 'No supported project language or manifest detected.'));
    } else {
      filtered.forEach((language) => {
        const row = node('div', 'check language-entry language-' + languageCategory(language));
        row.append(node('i', '', '◆'), node('span', '', language), node('small', '', languageCategory(language).toUpperCase()));
        root.append(row);
      });
    }
    el('language-count').textContent = filtered.length + ' of ' + languageInventory.length + ' detected language(s) · ' + (group === 'all' ? 'all groups' : group);
  }

  function renderToolchains(toolchains) {
    languageInventory = [...new Set(toolchains)].sort((left, right) => left.localeCompare(right));
    filterToolchains();
  }

  function renderGit(data) {
    el('git-branch').textContent = data.branch || 'Unknown';
    const state = el('git-state');
    state.textContent = !data.available ? 'GIT UNAVAILABLE' : data.dirty ? 'UNCOMMITTED CHANGES' : 'CLEAN WORKTREE';
    state.classList.toggle('warning-state', Boolean(data.available && data.dirty));
    state.classList.toggle('healthy-state', Boolean(data.available && !data.dirty));
  }

  function renderRules(targetId, rules, emptyMessage) {
    const root = el(targetId);
    root.replaceChildren();
    if (!rules || !rules.length) {
      root.append(node('small', 'empty-state', emptyMessage));
      return;
    }
    rules.forEach((rule) => {
      const row = node('div', 'rule-row');
      row.append(node('code', '', rule));
      const copy = node('button', '', 'COPY');
      copy.type = 'button';
      copy.setAttribute('aria-label', 'Copy policy rule ' + rule);
      copy.addEventListener('click', () => copyText(rule, 'Policy rule copied'));
      row.append(copy);
      root.append(row);
    });
  }

  function renderPolicy(policy, configuration) {
    el('policy-default').textContent = policy.default;
    el('policy-summary').textContent = policy.allowCount + ' explicit allow · ' + policy.denyCount + ' explicit deny';
    el('policy-status').textContent = policy.status.toUpperCase();
    el('policy-center').textContent = policy.default.toUpperCase();
    el('allow-count').textContent = String(policy.allowCount);
    el('deny-count').textContent = String(policy.denyCount);
    el('allow-rules-count').textContent = String(policy.allowCount);
    el('deny-rules-count').textContent = String(policy.denyCount);
    renderRules('allow-rules', policy.allow, 'No explicit allow rules');
    renderRules('deny-rules', policy.deny, 'No explicit deny rules');
    el('configured-profile').textContent = (configuration.verificationProfile || 'standard').toUpperCase();
    el('configured-retention').textContent = Number(configuration.maxEvents || 5000).toLocaleString();
  }

  async function evaluatePolicy() {
    const input = el('policy-tool');
    const button = el('policy-evaluate');
    const root = el('policy-result');
    const tool = input.value.trim();
    if (!tool) {
      root.className = 'policy-result is-error';
      root.replaceChildren(node('span', '', 'ENTER A TOOL'), node('small', '', 'A tool identifier is required.'));
      input.focus();
      return;
    }
    button.disabled = true;
    root.className = 'policy-result is-pending';
    root.replaceChildren(node('span', '', 'EVALUATING'), node('small', '', 'Checking local workspace rules…'));
    try {
      const response = await fetch('/api/policy/evaluate?tool=' + encodeURIComponent(tool), {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Policy evaluation failed');
      const allowed = data.decision === 'allow';
      root.className = 'policy-result ' + (allowed ? 'is-allow' : 'is-deny');
      root.replaceChildren(
        node('span', '', data.decision.toUpperCase()),
        node('small', '', data.reason.replaceAll('-', ' ') + (data.matchedRule ? ' · ' + data.matchedRule : ' · no matching rule')),
      );
    } catch (error) {
      root.className = 'policy-result is-error';
      root.replaceChildren(node('span', '', 'UNAVAILABLE'), node('small', '', error instanceof Error ? error.message : 'Could not evaluate policy'));
    } finally {
      button.disabled = false;
    }
  }

  function renderVerification(verification) {
    const status = el('verification-status');
    if (!verification) {
      status.textContent = '—';
      status.className = 'word';
      el('verification-detail').textContent = 'No verification run recorded';
      el('verification-profile').textContent = 'AWAITING FIRST RUN';
      return;
    }
    const passed = verification.status === 'passed';
    status.textContent = verification.status.toUpperCase();
    status.className = 'word ' + (passed ? 'status-good' : 'status-bad');
    el('verification-detail').textContent =
      verification.passed + '/' + verification.total + ' checks passed · ' + formatTime(verification.timestamp);
    el('verification-profile').textContent = (verification.profile || 'unknown').toUpperCase() + ' PROFILE';
  }

  function renderEvents(events) {
    const root = el('activity-list');
    root.replaceChildren();
    const selectedType = el('activity-filter').value;
    const query = el('activity-search').value.trim().toLowerCase();
    const filtered = events.filter((event) => {
      const searchable = [
        event.type, event.status, event.detail, event.timestamp, event.correlationId,
        event.profile, event.reason, ...(event.checks || []).map((check) => check.name + ' ' + check.status),
      ].join(' ').toLowerCase();
      return (selectedType === 'all' || event.type === selectedType) && (!query || searchable.includes(query));
    });
    el('activity-count').textContent = filtered.length + ' of ' + events.length + ' recent events';
    if (!filtered.length) {
      root.append(node('p', 'empty-state', events.length
        ? 'Nothing matches these filters. Clear the search or select another event type.'
        : 'No local activity yet. Run forge verify or a guard command to create the first event.'));
      return;
    }
    filtered.forEach((event) => {
      const row = node('article', 'event');
      const icon = event.type === 'verification' ? '✓'
        : event.type === 'webhook-signature' ? '⌁'
          : event.type === 'guard-decision' ? '◇' : '↳';
      row.append(node('i', 'event-icon', icon));
      const details = node('div', 'event-details');
      const heading = node('div', 'event-heading');
      heading.append(node('b', '', event.type.replaceAll('-', ' ')));
      heading.append(node('time', '', formatTime(event.timestamp)));
      details.append(heading);
      if (event.detail) details.append(node('small', 'event-detail', event.detail));
      if (event.correlationId) {
        details.append(node('small', 'event-correlation', 'RUN ' + event.correlationId.slice(0, 12)));
      }
      if (event.checks && event.checks.length) {
        const disclosure = node('details', 'event-checks');
        disclosure.append(node('summary', '', 'View ' + event.checks.length + ' verification checks'));
        const list = node('div', 'event-check-list');
        event.checks.forEach((check) => {
          const item = node('div', 'event-check');
          item.append(node('span', '', check.name));
          item.append(node('em', check.status === 'passed' ? 'check-good' : 'check-bad', check.status));
          list.append(item);
        });
        disclosure.append(list);
        details.append(disclosure);
      }
      const bad = ['failed', 'invalid', 'deny', 'replay'].includes(event.status);
      const state = node('em', 'event-state ' + (bad ? 'danger' : 'success'), event.status);
      row.append(details, state);
      root.append(row);
    });
  }

  function renderPlan(data) {
    const root = el('plan-steps');
    root.replaceChildren();
    latestPlan = data.checks || [];
    const count = latestPlan.length;
    el('plan-summary').textContent = count + ' planned check(s) · ' + data.profile + ' profile · no commands executed · '
      + (data.timeoutSeconds || 120) + 's/step · ' + (data.retries || 0) + ' retries' + (data.selectedChecks ? ' · selected checks' : '');
    el('plan-check-count').textContent = String(count).padStart(2, '0');
    el('plan-execute-command').textContent = data.executeCommand || 'forge verify . --profile ' + data.profile;
    el('copy-plan').disabled = count === 0;
    if (!activeRunId) el('run-verification').disabled = count === 0;
    if (!count) {
      root.append(node('p', 'empty-state', 'No checks are declared for this project profile.'));
      return;
    }
    latestPlan.forEach((step, index) => {
      const row = node('div', 'plan-step');
      const number = node('span', 'plan-index', String(index + 1).padStart(2, '0'));
      const details = node('div', 'plan-step-details');
      details.append(node('b', '', step.name));
      details.append(node('code', '', [step.command, ...step.args].join(' ') + ' · ' + Math.ceil((step.timeoutMs || data.timeoutMs || 120000) / 1000) + 's timeout'));
      const copy = node('button', 'plan-copy', 'COPY');
      copy.type = 'button';
      copy.setAttribute('aria-label', 'Copy command for ' + step.name);
      copy.addEventListener('click', () => copyText([step.command, ...step.args].join(' '), 'Verification command copied'));
      row.append(number, details, copy);
      root.append(row);
    });
  }

  const terminalRunStates = new Set(['passed', 'failed', 'cancelled', 'error']);

  function renderVerificationRun(run) {
    const status = el('run-status');
    const detail = el('run-detail');
    const count = el('run-count');
    const fill = el('run-progress-fill');
    const track = el('run-progress-track');
    const root = el('run-checks');
    root.replaceChildren();
    if (!run) {
      status.textContent = 'READY';
      status.className = 'run-state';
      detail.textContent = 'No verification has been run from this Control Center yet.';
      count.textContent = '0/0';
      fill.style.width = '0%';
      track.setAttribute('aria-valuenow', '0');
      root.append(node('p', 'empty-state', 'Preview the commands, then start a local run.'));
      el('run-verification').disabled = latestPlan.length === 0;
      el('cancel-verification').disabled = true;
      return;
    }
    const active = !terminalRunStates.has(run.status);
    const completed = Number(run.completed || 0);
    const total = Number(run.total || 0);
    const percent = total ? Math.round(completed / total * 100) : 0;
    status.textContent = String(run.status || 'unknown').toUpperCase();
    status.className = 'run-state run-state-' + run.status;
    count.textContent = completed + '/' + total;
    fill.style.width = percent + '%';
    track.setAttribute('aria-valuenow', String(percent));
    const started = run.startedAt ? formatTime(run.startedAt) : 'Queued';
    detail.textContent = (run.profile || 'standard').toUpperCase() + ' PROFILE · '
      + (run.activeCheck ? 'RUNNING ' + run.activeCheck : started)
      + (run.evidenceSaved ? ' · EVIDENCE SAVED' : '');
    (run.checks || []).forEach((check, index) => {
      const row = node('div', 'run-step run-step-' + check.status);
      const marker = node('span', 'run-step-marker',
        check.status === 'passed' ? '✓'
          : check.status === 'running' ? '↻'
            : check.status === 'failed' || check.status === 'error' ? '!'
              : check.status === 'cancelled' ? '×' : String(index + 1).padStart(2, '0'));
      const description = node('div', 'run-step-description');
      description.append(node('b', '', check.name));
      const timing = [];
      if (check.durationMs) timing.push((check.durationMs / 1000).toFixed(1) + 's');
      if (check.attempts > 1) timing.push(check.attempts + ' attempts');
      if (check.errorCode) timing.push(check.errorCode);
      if (check.error) timing.push(check.error);
      if (timing.length) description.append(node('small', '', timing.join(' · ')));
      row.append(marker, description, node('em', '', String(check.status || 'queued').toUpperCase()));
      root.append(row);
    });
    if (run.error) root.append(node('p', 'run-warning', run.error));
    if (run.evidenceWarning) root.append(node('p', 'run-warning', 'Run finished, but evidence could not be saved: ' + run.evidenceWarning));
    if (!run.checks || !run.checks.length) root.append(node('p', 'empty-state', 'No checks were included in this run.'));
    el('run-verification').disabled = active || latestPlan.length === 0;
    el('cancel-verification').disabled = !active;
  }

  function scheduleRunPoll(runId, milliseconds = 800) {
    window.clearTimeout(runPollTimer);
    runPollTimer = window.setTimeout(() => { void pollVerificationRun(runId); }, milliseconds);
  }

  async function pollVerificationRun(runId) {
    if (runPollInFlight || !runId) return;
    runPollInFlight = true;
    try {
      const response = await fetch('/api/verification-runs/' + encodeURIComponent(runId), {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Verification status request failed');
      const run = data.run;
      renderVerificationRun(run);
      if (!terminalRunStates.has(run.status)) {
        activeRunId = runId;
        scheduleRunPoll(runId, document.hidden ? 1800 : 700);
      } else {
        activeRunId = null;
        window.clearTimeout(runPollTimer);
        await refresh();
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not retrieve verification progress');
      if (activeRunId === runId) scheduleRunPoll(runId, 1800);
    } finally {
      runPollInFlight = false;
    }
  }

  async function loadLatestRun() {
    try {
      const response = await fetch('/api/verification-runs', {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('Verification history request failed');
      const data = await response.json();
      const latest = (data.runs || [])[0] || null;
      renderVerificationRun(latest);
      if (latest && !terminalRunStates.has(latest.status)) {
        activeRunId = latest.id;
        scheduleRunPoll(latest.id, 250);
      }
    } catch {
      renderVerificationRun(null);
    }
  }

  async function startVerification() {
    const button = el('run-verification');
    if (button.disabled) return;
    button.disabled = true;
    el('cancel-verification').disabled = true;
    el('run-status').textContent = 'STARTING';
    el('run-detail').textContent = 'Submitting the selected verification profile…';
    try {
      const only = el('plan-only').value.trim();
      const payload = {
        profile: el('plan-profile').value,
        timeoutSeconds: Number(el('plan-timeout').value),
        retries: Number(el('plan-retries').value),
        only: only || null,
      };
      const response = await fetch('/api/verification-runs', {
        method: 'POST',
        cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not start verification');
      activeRunId = data.run.id;
      renderVerificationRun(data.run);
      scheduleRunPoll(activeRunId, 250);
      notify('Local verification started');
    } catch (error) {
      el('run-status').textContent = 'NOT STARTED';
      el('run-detail').textContent = error instanceof Error ? error.message : 'Verification could not start';
      button.disabled = latestPlan.length === 0;
      notify(error instanceof Error ? error.message : 'Could not start verification');
    }
  }

  async function cancelVerification() {
    if (!activeRunId) return;
    const button = el('cancel-verification');
    button.disabled = true;
    try {
      const response = await fetch('/api/verification-runs/' + encodeURIComponent(activeRunId) + '/cancel', {
        method: 'POST',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not cancel verification');
      renderVerificationRun(data.run);
      scheduleRunPoll(activeRunId, 250);
      notify('Cancellation requested');
    } catch (error) {
      button.disabled = false;
      notify(error instanceof Error ? error.message : 'Could not cancel verification');
    }
  }

  async function previewPlan() {
    const button = el('preview-plan');
    button.disabled = true;
    el('plan-summary').textContent = 'Building a read-only verification plan…';
    try {
      const profile = el('plan-profile').value;
      const timeout = el('plan-timeout').value;
      const retries = el('plan-retries').value;
      const only = el('plan-only').value.trim();
      const query = new window.URLSearchParams({ profile, timeout, retries });
      if (only) query.set('only', only);
      const response = await fetch('/api/plan?' + query.toString(), {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Verification plan request returned HTTP ' + response.status);
      renderPlan(data);
    } catch (error) {
      el('plan-summary').textContent = 'Plan preview unavailable';
      notify(error instanceof Error ? error.message : 'Could not preview verification plan');
    } finally {
      button.disabled = false;
    }
  }

  async function refreshEngine() {
    const summary = el('engine-summary');
    try {
      const [planResponse, tracesResponse, deployResponse] = await Promise.all([
        fetch('/api/engine/plan?profile=standard', { cache: 'no-store', headers: { Accept: 'application/json' } }),
        fetch('/api/traces?limit=6', { cache: 'no-store', headers: { Accept: 'application/json' } }),
        fetch('/api/deployment/plan', { cache: 'no-store', headers: { Accept: 'application/json' } }),
      ]);
      const [plan, traceData, deployment] = await Promise.all([
        planResponse.json(), tracesResponse.json(), deployResponse.json(),
      ]);
      if (!planResponse.ok) throw new Error(plan.error || 'Engine plan unavailable');
      if (!tracesResponse.ok) throw new Error(traceData.error || 'Trace index unavailable');
      if (!deployResponse.ok) throw new Error(deployment.error || 'Deployment preflight unavailable');

      summary.textContent = plan.total + ' checks inferred · ' + plan.stages.length + ' stages';
      el('engine-check-count').textContent = String(plan.total).padStart(2, '0');
      const stages = el('engine-stages');
      stages.replaceChildren();
      (plan.stages || []).forEach((stage) => {
        const item = node('div', 'engine-stage');
        item.append(node('span', '', stage.id));
        item.append(node('strong', '', stage.label));
        stages.append(item);
      });
      const checks = el('engine-checks');
      checks.replaceChildren();
      (plan.checks || []).forEach((check) => {
        const row = node('div', 'check');
        row.append(node('i', '', '◇'));
        row.append(node('span', '', check.name));
        const command = node('small', '', [check.command, ...(check.args || [])].join(' '));
        command.title = command.textContent;
        row.append(command);
        checks.append(row);
      });
      if (!plan.checks?.length) checks.append(node('p', 'empty-state', 'No project checks were inferred for this profile.'));

      const traces = el('engine-traces');
      traces.replaceChildren();
      const items = traceData.traces || [];
      if (!items.length) traces.append(node('p', 'empty-state', 'No execution traces yet. Run the engine to create the first trace.'));
      items.forEach((trace) => {
        const entry = node('div', 'trace-entry');
        const open = node('button', '', trace.traceId + ' · ' + String(trace.status || 'unknown').toUpperCase());
        open.type = 'button';
        open.addEventListener('click', () => { void openTrace(trace.traceId); });
        entry.append(open, node('small', '', trace.score === null ? '—' : trace.score + '/100'));
        traces.append(entry);
      });

      const ready = (deployment.checks || []).filter((check) => check.status === 'ready').length;
      const status = deployment.ready ? 'READY FOR HUMAN APPROVAL' : 'BLOCKED · ' + ready + '/' + (deployment.checks || []).length + ' GATES READY';
      el('deploy-status').textContent = status;
      el('deploy-detail').textContent = deployment.nextAction || 'Review the deployment gate results.';
    } catch (error) {
      summary.textContent = 'Engine data unavailable';
      notify(error instanceof Error ? error.message : 'Could not load engine status');
    }
  }

  async function openTrace(traceId) {
    const detail = el('engine-trace-detail');
    detail.hidden = false;
    detail.textContent = 'Loading trace ' + traceId + '…';
    try {
      const response = await fetch('/api/traces/' + encodeURIComponent(traceId), {
        cache: 'no-store', headers: { Accept: 'application/json' },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Trace could not be read');
      const trace = payload.trace;
      const lines = [
        'TRACE ' + trace.traceId,
        'STATUS ' + trace.status,
        'EVENTS ' + trace.events.length,
        'EVALUATION ' + (trace.evaluation?.verdict || 'not available')
          + ' · ' + (trace.evaluation?.score ?? '—') + '/100',
        '',
        ...(trace.events || []).map((event) => event.timestamp + '  ' + event.type
          + (event.data?.name ? '  ' + event.data.name : '')
          + (event.data?.status ? '  ' + event.data.status : '')),
      ];
      detail.textContent = lines.join('\n');
    } catch (error) {
      detail.textContent = error instanceof Error ? error.message : 'Trace could not be loaded';
    }
  }

  async function refreshDeploymentPlan() {
    const button = el('engine-deploy-plan');
    button.disabled = true;
    try {
      const response = await fetch('/api/deployment/plan', {
        cache: 'no-store', headers: { Accept: 'application/json' },
      });
      const plan = await response.json();
      if (!response.ok) throw new Error(plan.error || 'Deployment preflight failed');
      const ready = plan.checks.filter((check) => check.status === 'ready').length;
      el('deploy-status').textContent = plan.ready ? 'READY FOR HUMAN APPROVAL' : 'BLOCKED · ' + ready + '/' + plan.checks.length + ' GATES READY';
      el('deploy-detail').textContent = plan.checks.map((check) => check.status.toUpperCase() + ' · ' + check.label + ' — ' + check.detail).join(' | ');
      notify(plan.ready ? 'Preflight ready; protected approval is still required' : 'Deployment preflight is blocked');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not run deployment preflight');
    } finally {
      button.disabled = false;
    }
  }

  function activateNavigation() {
    const links = [...document.querySelectorAll('[data-nav]')];
    const sections = links.map((link) => el(link.dataset.nav)).filter(Boolean);
    if (typeof window.IntersectionObserver !== 'function') return;
    const observer = new window.IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting)
        .sort((left, right) => right.intersectionRatio - left.intersectionRatio)[0];
      if (!visible) return;
      const id = visible.target.id;
      links.forEach((link) => {
        const active = link.dataset.nav === id;
        link.classList.toggle('active', active);
        if (active) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
      el('breadcrumb-current').textContent = id.replaceAll('-', ' ').toUpperCase();
    }, { rootMargin: '-18% 0px -68% 0px', threshold: [0, 0.15, 0.4] });
    sections.forEach((section) => observer.observe(section));
  }

  async function refresh() {
    if (refreshInFlight) {
      refreshPending = true;
      return;
    }
    refreshInFlight = true;
    const button = el('refresh');
    button.disabled = true;
    document.body.classList.add('is-refreshing');
    try {
      const response = await fetch('/api/overview', {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error('Dashboard request returned HTTP ' + response.status);
      const data = await response.json();
      el('project-name').textContent = data.project.name;
      el('project-path').textContent = data.project.root;
      el('project-version').textContent = data.project.version;
      el('runtime-version').textContent = 'Node ' + data.runtime.node;
      el('runtime-platform').textContent = data.runtime.platform + ' / ' + data.runtime.architecture;
      el('ready-count').textContent = data.readiness.pass + '/' + data.readiness.total;
      el('ready-label').textContent = 'Repository checks ready';
      el('warn-count').textContent = String(data.readiness.warn);
      el('ready-meter').style.width = (data.readiness.pass / Math.max(1, data.readiness.total) * 100) + '%';
      el('warn-meter').style.width = (data.readiness.warn / Math.max(1, data.readiness.total) * 100) + '%';
      el('script-count').textContent = String(data.capabilities.scriptCount);
      el('dependency-count').textContent = data.capabilities.runtimeDependencies + ' runtime dependencies';
      el('checked-at').textContent = 'Updated ' + new Date(data.generatedAt).toLocaleTimeString();
      el('last-refresh').textContent = 'SYNCED ' + new Date(data.generatedAt).toLocaleTimeString();
      renderPolicy(data.policy, data.configuration || {});
      renderVerification(data.verification);
      await evaluatePolicy();
      renderChecks(data.readiness.checks);
      renderToolchains(data.toolchains || []);
      renderGit(data.git || { available: false, branch: 'Unknown', dirty: false });
      activityEvents = data.activity || [];
      renderEvents(activityEvents);
      await refreshEngine();
    } catch (error) {
      el('last-refresh').textContent = 'SYNC FAILED';
      notify(error instanceof Error ? error.message : 'Could not refresh the dashboard');
    } finally {
      button.disabled = false;
      document.body.classList.remove('is-refreshing');
      refreshInFlight = false;
      if (refreshPending) {
        refreshPending = false;
        window.setTimeout(() => { void refresh(); }, 0);
      }
    }
  }

  el('engine-plan').addEventListener('click', refreshEngine);
  el('engine-run').addEventListener('click', () => {
    document.getElementById('planner').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (!el('run-verification').disabled) startVerification();
    else previewPlan().then(() => {
      if (!el('run-verification').disabled) startVerification();
    });
  });
  el('engine-deploy-plan').addEventListener('click', refreshDeploymentPlan);
  el('refresh').addEventListener('click', refresh);
  el('refresh-checks').addEventListener('click', refresh);
  el('activity-filter').addEventListener('change', () => renderEvents(activityEvents));
  el('language-search').addEventListener('input', filterToolchains);
  el('language-group').addEventListener('change', filterToolchains);
  el('language-reset').addEventListener('click', () => {
    el('language-search').value = '';
    el('language-group').value = 'all';
    filterToolchains();
  });
  el('activity-search').addEventListener('input', () => renderEvents(activityEvents));
  el('preview-plan').addEventListener('click', previewPlan);
  el('run-verification').addEventListener('click', startVerification);
  el('cancel-verification').addEventListener('click', cancelVerification);
  el('plan-profile').addEventListener('change', previewPlan);
  el('plan-timeout').addEventListener('change', previewPlan);
  el('plan-retries').addEventListener('change', previewPlan);
  el('plan-only').addEventListener('change', previewPlan);
  el('plan-only').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') previewPlan();
  });
  el('policy-evaluate').addEventListener('click', evaluatePolicy);
  el('policy-tool').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') evaluatePolicy();
  });
  el('copy-plan').addEventListener('click', () => {
    const text = latestPlan.map((step) => [step.command, ...step.args].join(' ')).join('\n');
    copyText(text, 'Verification plan copied');
  });
  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', () => copyText(button.dataset.copy, 'Command copied'));
  });

  activateNavigation();
  refresh();
  previewPlan();
  renderVerificationRun(null);
  loadLatestRun();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refresh();
      if (activeRunId) scheduleRunPoll(activeRunId, 100);
    }
  });
  window.setInterval(() => {
    if (!document.hidden) refresh();
  }, 30000);
})();
