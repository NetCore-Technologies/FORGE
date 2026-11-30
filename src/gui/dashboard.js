(() => {
  'use strict';
  const el = (id) => document.getElementById(id);
  const toast = el('toast');
  function notify(message) {
    toast.textContent = message;
    toast.classList.add('show');
    window.setTimeout(() => toast.classList.remove('show'), 1800);
  }
  function node(tag, cls, text) {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text !== undefined) item.textContent = String(text);
    return item;
  }
  function renderChecks(checks) {
    const root = el('checks');
    root.replaceChildren();
    checks.forEach((check) => {
      const row = node('div', 'check');
      row.append(node('i', check.status === 'ready' ? '' : 'warn', check.status === 'ready' ? '✓' : '!'));
      row.append(node('span', '', check.name));
      const small = node('small', '', check.path);
      small.title = check.path;
      row.append(small);
      root.append(row);
    });
  }
  let activityEvents = [];
  function renderToolchains(toolchains) {
    const root = el('toolchains');
    root.replaceChildren();
    if (!toolchains.length) {
      root.append(node('p', '', 'No supported project manifest detected.'));
      return;
    }
    toolchains.forEach((toolchain) => {
      const row = node('div', 'check');
      row.append(node('i', '', '◆'), node('span', '', toolchain), node('small', '', 'Detected'));
      root.append(row);
    });
  }
  function renderGit(data) {
    el('git-branch').textContent = data.branch;
    el('git-state').textContent = !data.available ? 'GIT UNAVAILABLE' : data.dirty ? 'UNCOMMITTED CHANGES' : 'CLEAN WORKTREE';
  }
  function renderEvents(events) {
    const root = el('activity-list');
    root.replaceChildren();
    const selectedType = el('activity-filter').value;
    const query = el('activity-search').value.trim().toLowerCase();
    const filtered = events.filter((event) => {
      const matchesType = selectedType === 'all' || event.type === selectedType;
      const matchesQuery = !query || [event.type, event.status, event.detail, event.timestamp].join(' ').toLowerCase().includes(query);
      return matchesType && matchesQuery;
    });
    el('activity-count').textContent = filtered.length + ' of ' + events.length + ' events';
    if (!filtered.length) {
      root.append(node('p', '', events.length ? 'No activity matches these filters.' : 'No local events yet. Run forge verify or a guard command to create activity.'));
      return;
    }
    filtered.forEach((event) => {
      const row = node('div', 'event');
      row.append(node('i', '', '⌁'));
      const details = node('div', '');
      details.append(node('b', '', event.type.replaceAll('-', ' ')));
      details.append(node('small', '', [event.timestamp, event.detail].filter(Boolean).join(' · ')));
      const state = node('em', ['failed', 'invalid', 'deny'].includes(event.status) ? 'danger' : '', event.status);
      row.append(details, state);
      root.append(row);
    });
  }
  function renderPlan(data) {
    const root = el('plan-steps');
    root.replaceChildren();
    el('plan-summary').textContent = data.checks.length + ' check(s) · ' + data.profile + ' profile · dry-run only';
    if (!data.checks.length) {
      root.append(node('p', '', 'No checks are declared for this project profile.'));
      return;
    }
    data.checks.forEach((step) => {
      const row = node('div', 'plan-step');
      const details = node('div', '');
      details.append(node('span', '', step.name));
      details.append(node('small', '', [step.command, ...step.args].join(' ')));
      const copy = node('button', '', 'COPY');
      copy.type = 'button';
      copy.setAttribute('aria-label', 'Copy command for ' + step.name);
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText([step.command, ...step.args].join(' '));
          notify('Verification command copied');
        } catch {
          notify('Clipboard unavailable; copy the command shown in the plan');
        }
      });
      row.append(details, copy);
      root.append(row);
    });
  }
  async function previewPlan() {
    const button = el('preview-plan');
    button.disabled = true;
    try {
      const profile = el('plan-profile').value;
      const response = await fetch('/api/plan?profile=' + encodeURIComponent(profile), {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Verification plan request returned HTTP ' + response.status);
      renderPlan(data);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not preview verification plan');
    } finally {
      button.disabled = false;
    }
  }
  async function refresh() {
    const button = el('refresh');
    button.disabled = true;
    try {
      const response = await fetch('/api/overview', { cache: 'no-store', headers: { Accept: 'application/json' } });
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
      el('policy-default').textContent = data.policy.default;
      el('policy-summary').textContent = data.policy.allowCount + ' explicit allow · ' + data.policy.denyCount + ' explicit deny';
      el('policy-status').textContent = data.policy.status.toUpperCase();
      el('policy-center').textContent = data.policy.default.toUpperCase();
      el('allow-count').textContent = String(data.policy.allowCount);
      el('deny-count').textContent = String(data.policy.denyCount);
      el('script-count').textContent = String(data.capabilities.scriptCount);
      el('dependency-count').textContent = data.capabilities.runtimeDependencies + ' runtime dependencies';
      el('checked-at').textContent = 'Updated ' + new Date(data.generatedAt).toLocaleTimeString();
      renderChecks(data.readiness.checks);
      renderToolchains(data.toolchains || []);
      renderGit(data.git || { available: false, branch: 'Unknown', dirty: false });
      activityEvents = data.activity;
      renderEvents(activityEvents);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not refresh the dashboard');
    } finally {
      button.disabled = false;
    }
  }
  el('refresh').addEventListener('click', refresh);
  el('refresh-checks').addEventListener('click', refresh);
  el('activity-filter').addEventListener('change', () => renderEvents(activityEvents));
  el('activity-search').addEventListener('input', () => renderEvents(activityEvents));
  el('preview-plan').addEventListener('click', previewPlan);
  el('plan-profile').addEventListener('change', previewPlan);
  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        notify('Command copied');
      } catch {
        notify('Clipboard unavailable; copy the command text manually');
      }
    });
  });
  refresh();
  previewPlan();
  window.setInterval(refresh, 30000);
})();
