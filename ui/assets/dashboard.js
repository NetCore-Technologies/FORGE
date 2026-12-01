(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const authShell = $('#auth-shell');
  const appShell = $('#app-shell');
  const pageContent = $('#page-content');
  const toast = $('#toast');
  const commandPalette = $('#command-palette');
  const commandPaletteSearch = $('#command-palette-search');
  const commandPaletteResults = $('#command-palette-results');
  const commandPaletteToggle = $('#command-palette-toggle');
  const commandPaletteClose = $('#command-palette-close');
  const keyboardShortcuts = $('#keyboard-shortcuts');
  const keyboardShortcutsClose = $('#keyboard-shortcuts-close');
  const state = {
    user: null,
    settings: null,
    overview: null,
    roadmapRequest: 0,
    roadmapTimer: null,
    currentRun: null,
    activeRunId: null,
    runTimer: null,
    traces: [],
    profileList: [],
    profileEditName: null,
    approvalRequired: false,
    traceComparison: null,
    ai: null,
    aiPlanDraft: null,
    aiEvaluation: null,
    fileExplorer: null,
    vaultPassword: null,
    vaultEntries: [],
    vaultError: null,
    revealedCredential: null,
    vaultLockTimer: null,
    buildingCandidate: false,
    candidateVerifications: {},
    githubDeployments: null,
    refreshingGitHubDeployments: false,
    themeTimer: null,
    workspaceBrowseTarget: null,
    refreshInFlight: false,
    commandIndex: 0,
    commandResults: [],
  };

  const pageNames = {
    overview: 'OVERVIEW',
    readiness: 'READINESS',
    roadmap: 'FEATURE ROADMAP',
    planner: 'VERIFY PLANNER',
    profiles: 'EXECUTION PROFILES',
    execution: 'EXECUTION ENGINE',
    traces: 'TRACES & EVIDENCE',
    deployments: 'DEPLOYMENTS',
    guardrails: 'GUARDRAILS',
    activity: 'ACTIVITY',
    scripts: 'PROJECT SCRIPTS',
    files: 'WORKSPACE FILES',
    cli: 'CLI COMMANDS',
    python: 'PYTHON SDK',
    assistant: 'AI ASSISTANT',
    evaluation: 'MODEL EVALUATION',
    installations: 'INSTALLATIONS',
    updates: 'SOFTWARE UPDATES',
    credentials: 'CREDENTIALS',
    settings: 'SETTINGS',
  };

  const commandTitles = Object.freeze({
    overview: 'Overview',
    readiness: 'Readiness',
    roadmap: 'Feature roadmap',
    planner: 'Verify planner',
    profiles: 'Execution profiles',
    execution: 'Execution engine',
    traces: 'Traces and evidence',
    deployments: 'Deployments',
    guardrails: 'Guardrails',
    activity: 'Activity',
    scripts: 'Project scripts',
    files: 'Workspace files',
    cli: 'CLI commands',
    python: 'Python SDK',
    assistant: 'AI assistant',
    evaluation: 'Model evaluation',
    installations: 'Installations',
    updates: 'Software updates',
    credentials: 'Credentials',
    settings: 'Settings and account',
  });
  const commandDescriptions = Object.freeze({
    overview: 'Workspace health, recent runs and useful next steps',
    readiness: 'Check project readiness and release gates',
    roadmap: 'Search the canonical 1,000-feature product roadmap',
    planner: 'Review checks and approval requirements before running',
    profiles: 'Save, compare and run reusable verification profiles',
    execution: 'Inspect and control verification runs',
    traces: 'Review execution traces and evidence',
    deployments: 'Inspect protected deployment readiness',
    guardrails: 'Review policy rules and execution boundaries',
    activity: 'Inspect recent workspace and policy activity',
    scripts: 'Browse and confirm project scripts',
    files: 'Inspect and edit workspace files',
    cli: 'Browse FORGE CLI commands',
    python: 'Explore the local Python SDK',
    assistant: 'Draft local AI-assisted verification plans',
    evaluation: 'Evaluate local models against quality gates',
    installations: 'Inspect local tool and integration status',
    credentials: 'Manage encrypted local credentials',
    settings: 'Manage account, theme and workspace preferences',
  });
  const commandKeywords = Object.freeze({
    overview: 'home dashboard status health summary',
    readiness: 'quality checks release preflight',
    roadmap: 'features backlog milestones progress',
    planner: 'verification checks plan approve',
    profiles: 'saved checks packs reusable',
    execution: 'run process cancel queue',
    traces: 'history evidence logs compare',
    deployments: 'release publish deployment',
    guardrails: 'security policy allow deny rules',
    activity: 'audit events history',
    scripts: 'npm package commands',
    files: 'editor explorer workspace directory',
    cli: 'terminal command line usage',
    python: 'sdk library client integration',
    assistant: 'ollama local inference ai',
    evaluation: 'benchmark model accuracy quality',
    installations: 'tools dependencies health',
    credentials: 'secrets vault tokens passwords',
    settings: 'preferences profile password appearance',
  });
  const commandCatalog = Object.freeze([
    ...Object.keys(pageNames).map((route) => Object.freeze({
      id: route,
      title: 'Open ' + commandTitles[route],
      description: commandDescriptions[route],
      category: route === 'overview' || route === 'readiness' || route === 'roadmap'
        || route === 'planner' || route === 'profiles' || route === 'execution'
        || route === 'traces' || route === 'deployments' ? 'WORKSPACE' : 'OPERATIONS',
      keywords: commandKeywords[route],
      route,
    })),
    Object.freeze({
      id: 'refresh',
      title: 'Refresh current page',
      description: 'Reload the current page data from the local Control Center',
      category: 'ACTION',
      keywords: 'reload update sync retry',
      action: 'refresh',
    }),
    Object.freeze({
      id: 'shortcuts',
      title: 'Show keyboard shortcuts',
      description: 'Review navigation and command-palette keyboard controls',
      category: 'HELP',
      keywords: 'keyboard hotkeys shortcut key bindings help',
      action: 'shortcuts',
    }),
  ]);

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }

  function updateCommandPalette() {
    const terms = commandPaletteSearch.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    state.commandResults = commandCatalog.filter((command) => {
      const searchable = [command.title, command.description, command.category, command.keywords]
        .join(' ').toLocaleLowerCase();
      return terms.every((term) => searchable.includes(term));
    });
    state.commandIndex = Math.min(state.commandIndex, Math.max(0, state.commandResults.length - 1));
    if (!state.commandResults.length) {
      commandPaletteResults.innerHTML = '<p class="command-palette-empty" role="status">No matching pages or actions. Try another search.</p>';
      commandPaletteSearch.removeAttribute('aria-activedescendant');
      return;
    }
    commandPaletteResults.innerHTML = state.commandResults.map((command, index) => (
      '<button type="button" class="command-palette-option" role="option" id="command-option-'
      + escapeHtml(command.id) + '" data-command-id="' + escapeHtml(command.id)
      + '" aria-selected="' + (index === state.commandIndex ? 'true' : 'false') + '">'
      + '<span class="command-palette-option-icon" aria-hidden="true">'
      + (command.action === 'refresh' ? '↻' : '↗')
      + '</span><span class="command-palette-option-copy"><strong>'
      + escapeHtml(command.title) + '</strong><small>'
      + escapeHtml(command.description) + '</small></span><span class="command-palette-category">'
      + escapeHtml(command.category) + '</span></button>'
    )).join('');
    commandPaletteSearch.setAttribute(
      'aria-activedescendant',
      'command-option-' + state.commandResults[state.commandIndex].id,
    );
  }

  function openCommandPalette() {
    if (keyboardShortcuts.open) keyboardShortcuts.close();
    if (appShell.hidden || !state.user || commandPalette.open || $('#dialog-root').firstChild) return;
    state.commandIndex = 0;
    commandPaletteSearch.value = '';
    updateCommandPalette();
    commandPalette.showModal();
    commandPaletteSearch.focus();
  }

  function closeCommandPalette() {
    if (commandPalette.open) commandPalette.close();
  }

  function openKeyboardShortcuts() {
    if (appShell.hidden || !state.user || keyboardShortcuts.open || $('#dialog-root').firstChild) return;
    closeCommandPalette();
    keyboardShortcuts.showModal();
    keyboardShortcutsClose.focus();
  }

  function closeKeyboardShortcuts() {
    if (keyboardShortcuts.open) keyboardShortcuts.close();
  }

  function executePaletteCommand(commandId) {
    const command = commandCatalog.find((item) => item.id === commandId);
    if (!command) return;
    closeCommandPalette();
    if (command.route) navigate(command.route);
    else if (command.action === 'refresh') {
      refreshPage().catch((error) => notify(error.message, 'error'));
    } else if (command.action === 'shortcuts') {
      openKeyboardShortcuts();
    }
  }

  function notify(message, kind = 'success') {
    toast.textContent = message;
    toast.dataset.kind = kind;
    toast.classList.add('show');
    window.clearTimeout(notify.timer);
    notify.timer = window.setTimeout(() => toast.classList.remove('show'), 3200);
  }

  async function api(route, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    const init = {
      method: options.method || 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    const response = await fetch(route, init);
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401 && !route.startsWith('/api/auth/')) {
      showAuth(false, 'Your local session expired. Sign in again to continue.');
    }
    if (!response.ok) {
      const detail = payload.error || 'Request failed with HTTP ' + response.status;
      const error = new Error(detail + ' [' + route + ']');
      error.status = response.status;
      throw error;
    }
    return payload;
  }


  function downloadTextFile(filename, content, contentType = 'application/json') {
    const blob = new Blob([content], { type: contentType + '; charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportTrace(id, format = 'json') {
    const result = await api('/api/export/traces/' + encodeURIComponent(id)
      + '?format=' + encodeURIComponent(format));
    downloadTextFile(result.filename, result.content, result.contentType);
    notify('Execution trace exported as ' + format.toUpperCase() + '.');
  }

  async function exportCurrentPlan() {
    const form = $('#planner-form');
    const options = form ? {
      profile: form.elements.profile.value,
      timeout: Number(form.elements.timeout.value),
      retries: Number(form.elements.retries.value),
      concurrency: Number(form.elements.concurrency.value),
    } : (state.planner || { profile: 'standard', timeout: 120, retries: 0, concurrency: 1 });
    const selected = form
      ? $$('input[name="selected-check"]:checked').map((input) => input.value)
      : [];
    if (form && !selected.length) throw new Error('Select at least one discovered check to export.');
    const query = new URLSearchParams({
      profile: options.profile || 'standard',
      timeout: String(options.timeout || 120),
      retries: String(options.retries || 0),
      concurrency: String(options.concurrency || 1),
    });
    if (selected.length) query.set('only', selected.join(','));
    const result = await api('/api/export/plan?' + query.toString());
    downloadTextFile(result.filename, result.content, result.contentType);
    notify('Inferred execution plan exported.');
  }


  function formatDate(value) {
    if (!value) return 'Not recorded';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  function bytes(value) {
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
    if (value < 1024 * 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB';
    return (value / 1024 / 1024 / 1024).toFixed(1) + ' GB';
  }

  function badge(status, label = status) {
    const normalized = ['ready', 'passed', 'online', 'active'].includes(String(status).toLowerCase())
      ? 'good' : ['pending', 'queued', 'running', 'cancelled'].includes(String(status).toLowerCase())
        ? 'pending' : ['blocked', 'failed', 'error', 'offline', 'unreadable'].includes(String(status).toLowerCase())
          ? 'bad' : 'neutral';
    return '<span class="status-badge ' + normalized + '">' + escapeHtml(label || 'unknown') + '</span>';
  }

  function iconBox(icon, tone = 'teal') {
    return '<span class="metric-icon ' + tone + '" aria-hidden="true">' + icon + '</span>';
  }

  function pageHeader(eyebrow, title, subtitle, action = '') {
    return '<section class="page-heading"><div><div class="eyebrow">' + escapeHtml(eyebrow)
      + '</div><h1>' + title + '</h1><p>' + escapeHtml(subtitle) + '</p></div>'
      + (action ? '<div class="page-heading-action">' + action + '</div>' : '') + '</section>';
  }

  function panel(title, eyebrow, body, extra = '') {
    return '<section class="panel"><header class="panel-heading"><div><div class="eyebrow">'
      + escapeHtml(eyebrow) + '</div><h2>' + escapeHtml(title) + '</h2></div>'
      + extra + '</header>' + body + '</section>';
  }

  function emptyState(title, detail, action = '') {
    return '<div class="empty-state"><span class="empty-symbol">◇</span><strong>' + escapeHtml(title)
      + '</strong><p>' + escapeHtml(detail) + '</p>' + action + '</div>';
  }

  function commandBox(command) {
    const safe = escapeHtml(command);
    return '<div class="command-box"><code>' + safe + '</code><button type="button" data-action="copy" data-copy="' + safe
      + '" aria-label="Copy command">COPY</button></div>';
  }

  function applyTheme() {
    if (!state.settings) return;
    let selected = state.settings.theme;
    if (selected === 'auto') {
      const now = new Date();
      const current = now.getHours() * 60 + now.getMinutes();
      const toMinutes = (value) => {
        const [hour, minute] = value.split(':').map(Number);
        return hour * 60 + minute;
      };
      const inInterval = (time, start, end) => start < end
        ? time >= start && time < end
        : time >= start || time < end;
      const morning = toMinutes(state.settings.morningStart);
      const afternoon = toMinutes(state.settings.afternoonStart || '13:00');
      const evening = toMinutes(state.settings.eveningStart);
      if (inInterval(current, morning, afternoon)) selected = 'morning';
      else if (inInterval(current, afternoon, evening)) selected = 'afternoon';
      else selected = 'evening';
    }
    document.documentElement.dataset.theme = selected;
    const toggle = $('#theme-toggle');
    if (toggle) {
      const icons = { morning: '☼', afternoon: '◒', evening: '☾' };
      toggle.textContent = icons[selected] || '◐';
      toggle.title = 'Current appearance: ' + selected + '. Click to cycle themes or open settings for automatic switching.';
    }
  }

  function showAuth(setupRequired, message = '') {
    window.clearTimeout(state.runTimer);
    state.runTimer = null;
    state.activeRunId = null;
    state.currentRun = null;
    clearCredentialVaultMemory();
    appShell.hidden = true;
    authShell.hidden = false;
    $('#setup-view').hidden = !setupRequired;
    $('#login-view').hidden = setupRequired;
    const messageBox = $('#auth-message');
    messageBox.hidden = !message;
    messageBox.textContent = message;
    if (setupRequired) {
      api('/api/auth/status').then((data) => {
        const workspace = $('#setup-workspace');
        if (workspace && !workspace.value) workspace.value = data.workspacePath || '';
      }).catch(() => {});
    }
  }

  function showApp(user, settings) {
    state.user = user;
    state.settings = settings;
    authShell.hidden = true;
    appShell.hidden = false;
    $('#sidebar-user').textContent = (user.displayName || user.username).toUpperCase();
    const expiry = user.sessionExpiresAt ? formatDate(user.sessionExpiresAt) : 'Local session active';
    $('#sidebar-session').textContent = 'Idle timeout ' + settings.sessionTimeoutMinutes + ' min · expires ' + expiry;
    applyTheme();
    renderCurrentPage();
    if (!state.themeTimer) {
      state.themeTimer = window.setInterval(applyTheme, 60_000);
    }
  }

  async function boot() {
    try {
      const status = await api('/api/auth/status');
      if (status.workspaceWarning) {
        notify('Saved workspace could not be restored. FORGE switched to the launch directory: ' + status.workspaceWarning, 'error');
      }
      if (status.setupRequired) {
        showAuth(true);
        return;
      }
      if (!status.authenticated) {
        showAuth(false, status.workspaceWarning || '');
        return;
      }
      const profile = await api('/api/auth/me');
      showApp(profile.user, profile.settings);
    } catch (error) {
      showAuth(true, error.message || 'Unable to start FORGE.');
    }
  }

  function setSetupStep(index) {
    const form = $('#setup-form');
    const panels = [...form.querySelectorAll('[data-onboarding-step]')];
    const labels = ['Your profile', 'Choose your workspace', 'Protect your account', 'Make it yours'];
    const safeIndex = Math.max(0, Math.min(panels.length - 1, index));
    form.dataset.currentStep = String(safeIndex);
    panels.forEach((panel, panelIndex) => {
      panel.hidden = panelIndex !== safeIndex;
    });
    $('#setup-step-index').textContent = 'STEP ' + String(safeIndex + 1).padStart(2, '0') + ' / 04';
    $('#setup-step-title').textContent = labels[safeIndex];
    const progress = $('#setup-step-progress');
    progress.style.width = ((safeIndex + 1) * 25) + '%';
    progress.parentElement.setAttribute('aria-valuenow', String(safeIndex + 1));
    const markers = [...$('.onboarding-progress-labels').children];
    markers.forEach((marker, markerIndex) => {
      marker.classList.toggle('active', markerIndex <= safeIndex);
      marker.setAttribute('aria-current', markerIndex === safeIndex ? 'step' : 'false');
    });
    const first = panels[safeIndex].querySelector('input,select,button');
    if (first && first.matches('input,select')) first.focus({ preventScroll: true });
  }

  function validateSetupStep(index) {
    const panel = $('#setup-form').querySelector('[data-onboarding-step="' + index + '"]');
    const fields = [...panel.querySelectorAll('input,select,textarea')];
    const invalid = fields.find((field) => !field.checkValidity());
    if (invalid) {
      invalid.reportValidity();
      invalid.focus();
      return false;
    }
    const values = new FormData($('#setup-form'));
    const message = $('#auth-message');
    if (index === 2 && values.get('password') !== values.get('confirmPassword')) {
      message.hidden = false;
      message.textContent = 'Password confirmation does not match.';
      $('#setup-form [name="confirmPassword"]').focus();
      return false;
    }
    if (index === 3) {
      const times = ['morningStart', 'afternoonStart', 'eveningStart'].map((name) => values.get(name));
      if (new Set(times).size !== times.length) {
        message.hidden = false;
        message.textContent = 'Choose a different start time for morning, afternoon and evening.';
        $('#setup-form [name="afternoonStart"]').focus();
        return false;
      }
    }
    message.hidden = true;
    message.textContent = '';
    return true;
  }

  function moveSetupStep(direction) {
    const form = $('#setup-form');
    const current = Number(form.dataset.currentStep || 0);
    if (direction > 0 && !validateSetupStep(current)) return;
    setSetupStep(current + direction);
    $('#auth-message').hidden = true;
  }

  async function setupAccount(event) {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Credential form is unavailable.');
    const currentStep = Number(form.dataset.currentStep || 0);
    if (currentStep !== 3) {
      moveSetupStep(1);
      return;
    }
    if (!validateSetupStep(3)) return;
    if (!validateSetupStep(2)) {
      setSetupStep(2);
      return;
    }
    const data = new FormData(form);
    const password = String(data.get('password') || '');
    if (password !== String(data.get('confirmPassword') || '')) {
      showAuth(true, 'Password confirmation does not match.');
      return;
    }
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    button.textContent = 'CREATING LOCAL ACCOUNT…';
    try {
      await api('/api/auth/setup', {
        method: 'POST',
        body: {
          username: data.get('username'),
          displayName: data.get('displayName'),
          password,
          confirmPassword: data.get('confirmPassword'),
          settings: {
            theme: data.get('theme'),
            morningStart: data.get('morningStart'),
            afternoonStart: data.get('afternoonStart'),
            eveningStart: data.get('eveningStart'),
            sessionTimeoutMinutes: Number(data.get('sessionTimeoutMinutes')),
            workspacePath: data.get('workspacePath'),
          },
        },
      });
      const profile = await api('/api/auth/me');
      notify('Local owner account created.');
      showApp(profile.user, profile.settings);
    } catch (error) {
      showAuth(true, error.message);
    } finally {
      button.disabled = false;
      button.innerHTML = 'CREATE LOCAL ACCOUNT <span>↗</span>';
    }
  }

  async function signIn(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    button.textContent = 'SIGNING IN…';
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: { username: data.get('username'), password: data.get('password') },
      });
      const profile = await api('/api/auth/me');
      form.reset();
      showApp(profile.user, profile.settings);
      notify('Signed in to your local workspace.');
    } catch (error) {
      const message = $('#auth-message');
      message.hidden = false;
      message.textContent = error.message;
    } finally {
      button.disabled = false;
      button.innerHTML = 'SIGN IN TO FORGE <span>↗</span>';
    }
  }

  async function signOut() {
    try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch { /* Session may already have expired. */ }
    state.user = null;
    state.settings = null;
    showAuth(false, 'You have signed out of the local Control Center.');
  }

  function routeName() {
    const segment = window.location.pathname.replace(/^\/+|\/+$/g, '');
    return pageNames[segment] ? segment : 'overview';
  }

  function navigate(route) {
    const target = pageNames[route] ? '/' + route : '/overview';
    if (routeName() === 'credentials' && target !== '/credentials') clearCredentialVaultMemory();
    if (routeName() === 'files' && target !== '/files' && state.fileExplorer?.dirty) {
      if (!window.confirm('Leave the file editor and discard your unsaved draft?')) return;
      state.fileExplorer.dirty = false;
      state.fileExplorer.preview = null;
    }
    if (window.location.pathname !== target) history.pushState({}, '', target);
    renderCurrentPage();
  }

  async function renderCurrentPage() {
    if (!state.user || appShell.hidden) return;
    const route = routeName();
    pageContent.innerHTML = '<div class="page-loading"><span class="spinner"></span> Loading ' + escapeHtml(pageNames[route]) + '…</div>';
    $$('.sidebar nav a').forEach((link) => {
      const active = link.dataset.route === '/' + route;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    $('#page-breadcrumb').textContent = pageNames[route];
    $('#last-refresh').textContent = 'LOCAL CONNECTION · READY';
    try {
      // A real authenticated request refreshes the server-side idle timer.
      await api('/api/auth/me');
      switch (route) {
        case 'overview': await renderOverview(); break;
        case 'readiness': await renderReadiness(); break;
        case 'roadmap': await renderRoadmap(); break;
        case 'planner': await renderPlanner(); break;
        case 'profiles': await renderProfiles(); break;
        case 'execution': await renderExecution(); break;
        case 'traces': await renderTraces(); break;
        case 'deployments': await renderDeployments(); break;
        case 'guardrails': await renderGuardrails(); break;
        case 'activity': await renderActivity(); break;
        case 'scripts': await renderScripts(); break;
        case 'files': await renderFiles(); break;
        case 'cli': renderCli(); break;
        case 'python': renderPython(); break;
        case 'assistant': await renderAssistant(); break;
        case 'evaluation': await renderModelEvaluation(); break;
        case 'installations': await renderInstallations(); break;
        case 'updates': await renderUpdates(); break;
        case 'credentials': await renderCredentials(); break;
        case 'settings': await renderSettings(); break;
        default: await renderOverview();
      }
    } catch (error) {
      console.error('[FORGE GUI] Page render failed:', error);
      if (error.status !== 401) notify(error.message, 'error');
      pageContent.innerHTML = pageHeader('WORKSPACE / ERROR', 'This page could not load.', error.message)
        + emptyState('Local request failed', 'Check the Control Center server and try again.');
    }
  }

  function roadmapDomainMarkup(data) {
    if (!data.returnedFeatures) {
      return emptyState('No matching capabilities', 'Adjust the search, implementation status or domain filter and try again.');
    }
    return data.domains.map((domain, index) => {
      const completed = domain.features.filter((feature) => feature.complete).length;
      const planned = domain.features.length - completed;
      const progress = domain.features.length ? Math.round(completed / domain.features.length * 100) : 0;
      return '<details class="roadmap-domain"' + (index < 2 ? ' open' : '') + '>'
        + '<summary class="roadmap-domain-summary"><span class="roadmap-domain-heading">'
        + '<span class="roadmap-domain-index">DOMAIN ' + String(domain.number).padStart(2, '0') + '</span>'
        + '<strong class="roadmap-domain-title">' + escapeHtml(domain.title) + '</strong>'
        + '</span><span class="roadmap-domain-meter"><span class="roadmap-domain-progress">'
        + completed + ' implemented · ' + planned + ' planned</span>'
        + '<progress max="' + domain.features.length + '" value="' + completed + '" aria-label="' + progress + '% implemented"></progress>'
        + '<span class="roadmap-domain-visible">' + domain.features.length + ' shown</span></span></summary>'
        + '<div class="roadmap-feature-list">' + domain.features.map((feature) =>
          '<div class="roadmap-feature ' + (feature.complete ? 'is-complete' : 'is-planned') + '" data-feature-id="' + escapeHtml(feature.featureId) + '">'
          + '<span class="roadmap-feature-id">' + escapeHtml(feature.featureId) + '</span>'
          + '<span class="roadmap-feature-title">' + escapeHtml(feature.title) + '</span>'
          + '<span class="roadmap-feature-status">' + (feature.complete ? 'IMPLEMENTED' : 'PLANNED') + '</span></div>'
        ).join('') + '</div></details>';
    }).join('');
  }

  async function refreshRoadmapResults() {
    const search = $('#roadmap-search');
    const status = $('#roadmap-status');
    const domain = $('#roadmap-domain');
    const results = $('#roadmap-domains');
    if (!search || !status || !domain || !results) return;
    const requestId = ++state.roadmapRequest;
    const params = new URLSearchParams({ q: search.value.slice(0, 160), status: status.value, limit: '1000' });
    if (domain.value !== 'all') params.set('domain', domain.value);
    const count = $('#roadmap-match-count');
    const error = $('#roadmap-error');
    if (count) count.textContent = 'Searching the canonical roadmap…';
    if (error) { error.hidden = true; error.textContent = ''; }
    try {
      const data = await api('/api/roadmap?' + params.toString());
      if (requestId !== state.roadmapRequest || routeName() !== 'roadmap') return;
      results.innerHTML = roadmapDomainMarkup(data);
      if (count) count.textContent = data.returnedFeatures + ' of ' + data.matchedFeatures
        + ' matching features shown' + (data.truncated ? ' · narrow the filters to see more' : '');
    } catch (cause) {
      if (requestId !== state.roadmapRequest || routeName() !== 'roadmap') return;
      results.innerHTML = emptyState('Roadmap unavailable', 'The canonical feature catalogue could not be loaded.');
      if (count) count.textContent = 'Unable to load feature data';
      if (error) { error.hidden = false; error.textContent = cause.message; }
    }
  }

  async function renderRoadmap() {
    const data = await api('/api/roadmap?limit=1000');
    const domainOptions = data.domains.map((domain) =>
      '<option value="' + domain.number + '">' + String(domain.number).padStart(2, '0') + ' · ' + escapeHtml(domain.title) + '</option>'
    ).join('');
    pageContent.innerHTML = pageHeader(
      '15 / PRODUCT DIRECTION',
      'The FORGE roadmap',
      'One canonical catalogue shared by the website, CLI, Control Center and Python SDK. Search tracked capabilities and see what is implemented versus planned.'
    )
      + '<section class="metric-grid">'
      + '<article class="metric-card"><span class="metric-icon">▦</span><div><small>TRACKED CAPABILITIES</small><strong id="roadmap-total">' + data.totalFeatures + '</strong><p>Across 20 product domains</p></div></article>'
      + '<article class="metric-card"><span class="metric-icon green">✓</span><div><small>IMPLEMENTED</small><strong>' + data.completedFeatures + '</strong><p>Tracked as complete</p></div></article>'
      + '<article class="metric-card"><span class="metric-icon amber">⌁</span><div><small>PLANNED</small><strong>' + data.plannedFeatures + '</strong><p>Not yet marked complete</p></div></article>'
      + '<article class="metric-card"><span class="metric-icon amber">↗</span><div><small>IMPLEMENTED SHARE</small><strong>' + Math.round(data.completedFeatures / data.totalFeatures * 100) + '%</strong><p>From the canonical roadmap</p></div></article>'
      + '</section>'
      + '<section class="panel roadmap-browser-panel"><header class="panel-heading"><div><div class="eyebrow">PRODUCT / DELIVERY CATALOGUE</div><h2>Explore all 1,000 features</h2><p class="panel-copy">Filter by feature ID, wording, status or product domain. Status is read from <code>docs/ROADMAP.md</code>.</p></div><span class="status-badge good">CANONICAL SOURCE</span></header>'
      + '<div class="roadmap-controls">'
      + '<label class="roadmap-control roadmap-search">SEARCH FEATURES<input id="roadmap-search" type="search" maxlength="160" placeholder="Feature ID or title — e.g. F0136" autocomplete="off"></label>'
      + '<label class="roadmap-control">IMPLEMENTATION STATUS<select id="roadmap-status"><option value="all">All features</option><option value="complete">Implemented only</option><option value="planned">Planned only</option></select></label>'
      + '<label class="roadmap-control">PRODUCT DOMAIN<select id="roadmap-domain"><option value="all">All 20 domains</option>' + domainOptions + '</select></label>'
      + '<button type="button" class="button button-secondary roadmap-reset" data-action="reset-roadmap">RESET FILTERS ↻</button>'
      + '</div><div class="roadmap-results-bar"><span id="roadmap-match-count" aria-live="polite">Loading feature list…</span><span id="roadmap-error" role="alert" hidden></span></div>'
      + '<div id="roadmap-domains" class="roadmap-domain-list">' + roadmapDomainMarkup(data) + '</div>'
      + '<p class="roadmap-disclaimer">Roadmap status records implementation tracking, not a production guarantee or delivery-date promise. Review each feature’s source, tests and evidence before relying on it.</p></section>'
      + '<section class="inline-actions roadmap-links"><a class="text-link" href="https://github.com/NetCore-Technologies/FORGE/blob/latest/development/docs/ROADMAP.md" target="_blank" rel="noreferrer">OPEN CANONICAL ROADMAP ↗</a><a class="text-link" href="https://github.com/NetCore-Technologies/FORGE/actions" target="_blank" rel="noreferrer">VIEW VERIFICATION HISTORY ↗</a></section>';
    $('#roadmap-match-count').textContent = data.returnedFeatures + ' of ' + data.matchedFeatures + ' matching features shown';
  }

  async function renderOverview() {
    const [overview, runs, traces, deployment, tasks, recommendations] = await Promise.all([
      api('/api/overview'),
      api('/api/verification-runs'),
      api('/api/traces?limit=4'),
      api('/api/deployment/plan'),
      api('/api/tasks'),
      api('/api/assistant/recommendations'),
    ]);
    state.overview = overview;
    const latest = (Array.isArray(runs.runs) ? runs.runs : [])[0] || null;
    state.currentRun = latest;
    const readinessChecks = Array.isArray(overview?.readiness?.checks)
      ? overview.readiness.checks.filter((item) => item && typeof item === 'object') : [];
    const deploymentChecks = Array.isArray(deployment?.checks)
      ? deployment.checks.filter((item) => item && typeof item === 'object') : [];
    const traceItems = Array.isArray(traces?.traces)
      ? traces.traces.filter((item) => item && typeof item.traceId === 'string') : [];
    const scripts = Array.isArray(tasks?.scripts) ? tasks.scripts : [];
    const recommendationItems = Array.isArray(recommendations?.recommendations)
      ? recommendations.recommendations.filter((item) => item && typeof item === 'object') : [];
    const total = Number.isSafeInteger(overview?.readiness?.total) ? overview.readiness.total : readinessChecks.length;
    const readyCount = Number.isSafeInteger(overview?.readiness?.pass)
      ? overview.readiness.pass : readinessChecks.filter((item) => item.status === 'ready').length;
    const readiness = Math.round((readyCount / Math.max(1, total)) * 100);
    const latestTrace = traceItems[0] || null;
    const failed = latest?.failed || latest?.errors || 0;
    const recommendationHtml = recommendationItems.map((item) =>
      '<article class="recommendation-item"><div class="recommendation-heading"><span class="recommendation-priority ' + escapeHtml(item.priority) + '">' + escapeHtml(item.priority.toUpperCase()) + '</span><strong>' + escapeHtml(item.title) + '</strong></div><p>' + escapeHtml(item.reason) + '</p><a class="text-link" href="' + escapeHtml(item.route) + '" data-route="' + escapeHtml(item.route) + '">' + escapeHtml(item.actionLabel) + ' ↗</a></article>'
    ).join('') || emptyState('No recommendations', 'FORGE has no further next-step suggestions from the current local signals.');

    pageContent.innerHTML = pageHeader('DEVELOPER WORKBENCH / LOCAL MODE',
      'Good work starts<br><span>with a clear view.</span>',
      'One workspace to inspect, execute, evaluate and deploy your project. Your code and execution data stay on this machine.',
      '<a class="button button-primary" href="/planner" data-route="/planner">PREVIEW VERIFICATION ↗</a> <a class="button button-quiet" href="/readiness" data-route="/readiness">INSPECT WORKSPACE</a>')
      + '<section class="project-strip"><div class="project-info">' + iconBox('F', 'ember')
      + '<div><small>ACTIVE PROJECT</small><strong>' + escapeHtml((overview.project?.name || 'Workspace')) + '</strong><span>' + escapeHtml((overview.project?.root || 'Local project')) + '</span></div></div>'
      + '<div class="project-meta"><div><small>VERSION</small><strong>' + escapeHtml((overview.project?.version || 'Unversioned')) + '</strong></div><div><small>RUNTIME</small><strong>Node ' + escapeHtml((overview.runtime?.node || 'unknown')) + '</strong></div><div><small>PLATFORM</small><strong>' + escapeHtml((overview.runtime?.platform || 'unknown') + ' / ' + (overview.runtime?.architecture || 'unknown')) + '</strong></div></div></section>'
      + '<section class="metric-grid">'
      + '<article class="metric-card">' + iconBox('◈') + '<div><small>REPOSITORY READINESS</small><strong>' + readyCount + '/' + total + '</strong><p>' + readiness + '% of local checks ready</p><div class="meter"><i style="width:' + readiness + '%"></i></div></div></article>'
      + '<article class="metric-card">' + iconBox('⌘', 'amber') + '<div><small>PROJECT SCRIPTS</small><strong>' + scripts.length + '</strong><p>' + escapeHtml(tasks?.packageManager || 'package manager') + ' scripts available for execution</p></div></article>'
      + '<article class="metric-card">' + iconBox('✓', 'green') + '<div><small>LATEST EXECUTION</small><strong>' + (latest ? escapeHtml(latest.status.toUpperCase()) : '—') + '</strong><p>' + (latest ? escapeHtml(latest.completed + '/' + latest.total + ' checks completed') : 'No execution recorded yet') + '</p></div></article>'
      + '<article class="metric-card">' + iconBox('✳', 'amber') + '<div><small>QUALITY SCORE</small><strong>' + (latest?.evaluation?.score ?? '—') + (latest?.evaluation ? '/100' : '') + '</strong><p>' + (latest?.evaluation ? escapeHtml(latest.evaluation.verdict) : 'Run the engine to calculate a score') + '</p></div></article>'
      + '</section>'
      + '<section class="dashboard-grid"><div class="stack">'
      + panel('Execution pipeline', 'LIVE / ENGINE', '<div class="pipeline-mini">' + stageItems(latest) + '</div><div class="inline-actions"><a class="text-link" href="/execution" data-route="/execution">OPEN EXECUTION ENGINE ↗</a><a class="text-link" href="/traces" data-route="/traces">TRACE HISTORY ↗</a></div>')
      + panel('Repository readiness', 'PROJECT HEALTH', '<div class="row-list">' + readinessChecks.slice(0, 7).map((item) => '<div class="data-row"><span>' + escapeHtml(item.name) + '</span>' + badge(item.status, item.status) + '</div>').join('') + '</div><a class="text-link" href="/readiness" data-route="/readiness">VIEW ALL CHECKS ↗</a>')
      + '</div><div class="stack">'
      + panel('Recent traces', 'OBSERVABILITY', traceItems.length ? '<div class="row-list">' + traceItems.map((trace) => traceRow(trace)).join('') + '</div><a class="text-link" href="/traces" data-route="/traces">OPEN TRACE EXPLORER ↗</a>' : emptyState('No traces yet', 'Start an execution to generate your first trace.'))
      + panel('Deployment gate', 'RELEASE SAFETY', '<div class="deploy-summary">' + badge(deployment?.ready ? 'ready' : 'blocked', deployment?.ready ? 'READY FOR REVIEW' : 'BLOCKED') + '<strong>' + deploymentChecks.filter((check) => check.status === 'ready').length + '/' + deploymentChecks.length + ' gates ready</strong><p>' + escapeHtml(deployment?.nextAction || 'Review the target-specific deployment preflight.') + '</p></div><a class="text-link" href="/deployments" data-route="/deployments">REVIEW DEPLOYMENT GATES ↗</a>')
      + panel('Local execution', 'PROJECT ACTIONS', '<p class="panel-copy">Run only scripts declared by this project. FORGE shows the exact command and asks for confirmation before execution.</p><a class="button button-secondary button-small" href="/scripts" data-route="/scripts">OPEN SCRIPT RUNNER ↗</a>')
      + '</div></section>'
      + panel('Recommended next steps', 'CONTEXT-AWARE · LOCAL SIGNALS', '<div class="recommendation-list">' + recommendationHtml + '</div>');
  }

  function stageItems(run) {
    const stages = [
      ['discover', 'Discover', '◉'], ['infer', 'Infer', '✳'],
      ['pre-hooks', 'Pre-hooks', '↳'], ['execute', 'Execute', '▶'],
      ['post-hooks', 'Post-hooks', '↳'], ['evaluate', 'Evaluate', '✓'],
      ['trace', 'Trace', '▤'], ['deploy', 'Deploy', '↗'],
    ];
    const active = run && ['queued', 'running', 'cancelling'].includes(run.status);
    const hookStageStatus = (phase) => {
      if (!run) return 'waiting';
      const hooks = run.hooks?.[phase] || [];
      const outcome = run.hookStages?.[phase];
      if (!hooks.length || outcome === 'passed' || outcome === 'not-configured') return 'complete';
      if (outcome === 'failed' || outcome === 'skipped') return 'failed';
      if (outcome === 'running') return 'running';
      return active ? 'pending' : 'failed';
    };
    return stages.map(([id, name, icon]) => {
      let status = !run ? 'waiting' : 'pending';
      if (id === 'discover' || id === 'infer') status = 'complete';
      else if (id === 'pre-hooks') status = hookStageStatus('preVerification');
      else if (id === 'post-hooks') status = hookStageStatus('postVerification');
      else if (id === 'execute') status = !run ? 'waiting' : active ? 'running' : run.status === 'passed' ? 'complete' : 'failed';
      else if (id === 'evaluate' || id === 'trace') status = !run ? 'waiting' : active ? 'pending' : run.status === 'passed' ? 'complete' : 'failed';
      return '<div class="pipeline-stage ' + status + '"><span>' + icon + '</span><b>' + name + '</b><small>' + (status === 'complete' ? 'COMPLETE' : status === 'running' ? 'RUNNING' : status === 'failed' ? 'FAILED' : 'QUEUED') + '</small></div>';
    }).join('');
  }

  function traceRow(trace) {
    return '<button type="button" class="trace-row" data-action="open-trace" data-id="' + escapeHtml(trace.traceId) + '"><span><strong>' + escapeHtml(trace.traceId.slice(0, 18)) + '…</strong><small>' + escapeHtml(formatDate(trace.startedAt || trace.modifiedAt)) + ' · ' + escapeHtml(trace.status) + '</small></span><b>' + (trace.score === null ? '—' : escapeHtml(trace.score + '/100')) + '</b></button>';
  }

  async function renderReadiness() {
    const overview = await api('/api/overview');
    state.overview = overview;
    const checks = overview.readiness.checks.map((item) => '<div class="readiness-row"><span class="readiness-mark ' + (item.status === 'ready' ? 'ok' : 'warning') + '">' + (item.status === 'ready' ? '✓' : '!') + '</span><div><strong>' + escapeHtml(item.name) + '</strong><small>' + escapeHtml(item.path) + '</small></div><span>' + badge(item.status, item.status.toUpperCase()) + '</span></div>').join('');
    const languages = overview.toolchains.map((name) => '<span class="chip">' + escapeHtml(name) + '</span>').join('');
    pageContent.innerHTML = pageHeader('01 / PROJECT HEALTH', 'Readiness overview', 'Inspect required project files, toolchains and source-control state. This scan does not execute project scripts.')
      + '<section class="metric-grid compact"><article class="metric-card">' + iconBox('✓', 'green') + '<div><small>READY CHECKS</small><strong>' + overview.readiness.pass + '/' + overview.readiness.total + '</strong></div></article><article class="metric-card">' + iconBox('!', 'amber') + '<div><small>ITEMS TO REVIEW</small><strong>' + overview.readiness.warn + '</strong></div></article><article class="metric-card"><div><small>GIT BRANCH</small><strong class="metric-text">' + escapeHtml(overview.git.branch) + '</strong><p>' + (overview.git.dirty ? 'Uncommitted changes' : overview.git.available ? 'Working tree clean' : 'Git unavailable') + '</p></div></article></section>'
      + '<section class="content-grid"><div class="stack">' + panel('Repository checks', 'LOCAL FILE SYSTEM', '<div class="readiness-list">' + checks + '</div><div class="panel-actions"><button class="button button-secondary" data-action="refresh-page">REFRESH CHECKS ↻</button></div>')
      + panel('Detected toolchains', 'MANIFESTS & SOURCE FILES', '<div class="chip-list">' + (languages || '<span class="muted">No supported toolchains detected.</span>') + '</div>')
      + '</div><div class="stack">' + panel('Source control', 'GIT WORKSPACE', '<div class="info-table"><div><small>BRANCH</small><strong>' + escapeHtml(overview.git.branch) + '</strong></div><div><small>WORKTREE</small>' + badge(overview.git.available ? overview.git.dirty ? 'pending' : 'ready' : 'offline', overview.git.dirty ? 'CHANGES PRESENT' : overview.git.available ? 'CLEAN' : 'NOT AVAILABLE') + '</div></div>')
      + panel('Next step', 'VERIFY', '<p class="panel-copy">Readiness checks confirm that expected files and metadata exist. Run a project-native verification plan separately to execute tests, lint and build commands.</p><a href="/planner" data-route="/planner" class="button button-primary button-small">BUILD VERIFICATION PLAN ↗</a>') + '</div></section>';
  }

  async function loadPlan(profile = 'standard', timeout = 120, retries = 0, concurrency = 1) {
    const query = new URLSearchParams({ profile, timeout: String(timeout), retries: String(retries), concurrency: String(concurrency) });
    return api('/api/engine/plan?' + query);
  }

  async function renderPlanner() {
    const params = state.planner || { profile: state.aiPlanDraft?.profile || 'standard', timeout: 120, retries: 0, concurrency: 1 };
    const plan = await loadPlan(params.profile, params.timeout, params.retries, params.concurrency || 1);
    state.plan = plan;
    state.approvalRequired = plan.approvalRequired === true;
    const draftedNames = new Set((state.aiPlanDraft?.selectedChecks || []).map((item) => item.name));
    const draftBanner = state.aiPlanDraft
      ? panel('AI plan ready for your review', 'NOT EXECUTED · HUMAN APPROVAL REQUIRED',
        '<p class="panel-copy">' + escapeHtml(state.aiPlanDraft.rationale) + '</p>'
        + '<p class="panel-copy">The local model proposed ' + draftedNames.size + ' check(s). Review the exact project commands below before execution.</p>'
        + (state.aiPlanDraft.riskNotes.length ? '<div class="readiness-list">' + state.aiPlanDraft.riskNotes.map((note) => '<div class="readiness-row"><span class="readiness-mark pending">!</span><div><strong>MODEL RISK NOTE</strong><small>' + escapeHtml(note) + '</small></div></div>').join('') + '</div>' : ''))
      : '';
    const dependencyCount = plan.checks.filter((check) => check.dependsOn?.length).length;
    const branchCount = plan.checks.filter((check) => check.runWhen).length;
    const conditionalSkipCount = plan.checks.filter((check) => check.enabled === false).length;
    const manifestBanner = panel('Workspace execution manifest', 'PLAN SOURCE / DEPENDENCIES / CONDITIONAL BRANCHES',
      '<div class="info-table"><div><small>OVERLAY FILE</small><strong>' + escapeHtml(plan.manifest?.path || '.forge/verification-manifest.json') + '</strong></div>'
      + '<div><small>OVERLAY STATUS</small><strong>' + (plan.manifest?.applied ? 'Applied' : 'Not configured') + '</strong></div>'
      + '<div><small>CHECKS IN PLAN</small><strong>' + plan.total + '</strong></div>'
      + '<div><small>DEPENDENCY EDGES</small><strong>' + dependencyCount + '</strong></div>'
      + '<div><small>OUTCOME BRANCHES</small><strong>' + branchCount + '</strong></div>'
      + '<div><small>CONDITIONALLY SKIPPED</small><strong>' + conditionalSkipCount + '</strong></div></div>'
      + '<p class="panel-copy">' + (plan.manifest?.applied
        ? 'The workspace overlay controls ordering and dependencies over existing discovered adapter checks. It cannot provide or execute arbitrary commands.'
        : 'No additional .forge overlay is active. Automatic discovery and any package.json forge.verification allowlists and scripts are still in effect.') + '</p>'
      + (plan.prerequisiteChecks?.length
        ? '<p class="panel-copy">Automatically included prerequisites: ' + plan.prerequisiteChecks.map(escapeHtml).join(', ') + '</p>' : ''));
    pageContent.innerHTML = pageHeader('02 / VERIFICATION', 'Plan before you run.', 'FORGE infers checks from project manifests and local toolchains. Review the commands, select the checks and then start a real local execution.')
      + draftBanner
      + manifestBanner
      + '<section class="content-grid"><div class="stack">'
      + '<section class="panel"><div class="eyebrow">CONFIGURATION</div><h2>Verification profile</h2><form id="planner-form" class="settings-form"><div class="form-grid"><label>PROFILE<select name="profile"><option value="quick" ' + (params.profile === 'quick' ? 'selected' : '') + '>Quick</option><option value="standard" ' + (params.profile === 'standard' ? 'selected' : '') + '>Standard</option><option value="release" ' + (params.profile === 'release' ? 'selected' : '') + '>Release</option></select></label><label>TIMEOUT (SECONDS)<input name="timeout" type="number" min="1" max="1800" value="' + params.timeout + '"></label><label>RETRIES<input name="retries" type="number" min="0" max="3" value="' + params.retries + '"></label><label>PARALLEL WORKERS<input name="concurrency" type="number" min="1" max="8" value="' + (params.concurrency || 1) + '"><small>Maximum checks running together</small></label></div><div class="form-actions"><button type="submit" class="button button-secondary">REBUILD PLAN ↻</button><button type="button" class="button button-primary" data-action="run-plan">RUN SELECTED CHECKS ↗</button><button type="button" class="button button-quiet" data-action="export-plan">EXPORT PLAN ↓</button></div></form></section>'
      + panel('Inferred checks', 'DETERMINISTIC PROJECT DISCOVERY', '<p class="panel-copy">' + plan.total + ' check(s) detected. Review every command before execution. Deselect checks you do not want to run.</p><div class="plan-check-list">' + plan.checks.map((check, index) => '<label class="plan-check"><input type="checkbox" name="selected-check" value="' + escapeHtml(check.name) + '" ' + (!state.aiPlanDraft || draftedNames.has(check.name) ? 'checked' : '') + '><span class="check-number">' + String(index + 1).padStart(2, '0') + '</span><span><strong>' + escapeHtml(check.name) + '</strong><small>' + escapeHtml([check.command, ...check.args].join(' ')) + '</small><small>' + escapeHtml([...(check.dependsOn?.length ? ['AFTER ' + check.dependsOn.join(', ')] : []), ...(check.runWhen ? ['ONLY WHEN ' + check.runWhen.check + ' = ' + check.runWhen.status] : []), ...(check.enabled === false ? [check.skipReason || 'CONDITION NOT MET'] : [])].join(' · ')) + '</small></span><em>' + escapeHtml(check.adapter) + '</em></label>').join('') + '</div>')
      + (plan.approvalRequired ? panel('Manual approval checkpoint', 'WORKSPACE POLICY',
        '<p class="panel-copy">This workspace requires explicit owner approval before verification commands can start. Review the selected checks and package hooks; a confirmation prompt will be shown before execution.</p>'
        + '<div class="info-table"><div><small>APPROVAL REQUIRED</small><strong>Yes · before execution</strong></div><div><small>APPROVER</small><strong>' + escapeHtml(state.user?.username || 'Local owner') + '</strong></div></div>')
        : '')
      + (plan.totalHooks ? panel('Verification lifecycle hooks', 'PACKAGE SCRIPTS · REVIEW BEFORE EXECUTION',
        '<p class="panel-copy">The following package scripts run automatically around verification. A failed pre-hook blocks checks; post-hooks run for cleanup unless the execution is cancelled.</p>'
        + '<div class="readiness-list">' + [...(plan.hooks?.preVerification || []), ...(plan.hooks?.postVerification || [])].map((hook) =>
          '<div class="readiness-row"><span class="readiness-mark warning">↳</span><div><strong>' + escapeHtml(hook.name) + '</strong><small>' + escapeHtml([hook.command, ...hook.args].join(' ')) + '</small></div><span>' + badge('pending', hook.name.includes(':preVerification:') ? 'PRE' : 'POST') + '</span></div>'
        ).join('') + '</div>')
        : panel('Verification lifecycle hooks', 'PACKAGE SCRIPTS', '<p class="panel-copy">No pre-verification or post-verification hooks are configured in this workspace.</p>'))
      + '</div><div class="stack">' + panel('Execution lifecycle', 'ENGINE STAGES', '<div class="pipeline-vertical">' + stageItems(null).replaceAll('pipeline-stage', 'pipeline-stage') + '</div>')
      + panel('Execution policy', 'SAFE LOCAL PROCESS RUNNER', '<div class="info-table"><div><small>EXECUTION LOCATION</small><strong>Local machine</strong></div><div><small>DEFAULT TIMEOUT</small><strong>' + params.timeout + ' seconds</strong></div><div><small>RETRY BUDGET</small><strong>' + params.retries + '</strong></div><div><small>PARALLEL WORKERS</small><strong>' + (params.concurrency || 1) + '</strong></div><div><small>TRACE FORMAT</small><strong>Correlated JSONL</strong></div></div><p class="muted">Running a check executes its declared project command. Inspect scripts and dependencies before starting.</p>') + '</div></section>';
  }



  function profileCheckMarkup(checks, selected = null) {
    return checks.map((check, index) => {
      const checked = selected ? selected.has(check.name) : index < 100;
      return '<label class="plan-check"><input type="checkbox" name="profile-check" value="' + escapeHtml(check.name) + '"'
        + (checked ? ' checked' : '') + '><span class="check-number">' + String(index + 1).padStart(2, '0')
        + '</span><span><strong>' + escapeHtml(check.name) + '</strong><small>'
        + escapeHtml([check.command, ...check.args].join(' ')) + '</small></span><em>'
        + escapeHtml(check.adapter) + '</em></label>';
    }).join('');
  }

  async function refreshProfileChecks(form) {
    if (!(form instanceof HTMLFormElement) || form.id !== 'execution-profile-form') return;
    const previouslySelected = new Set($$('input[name="profile-check"]:checked', form).map((input) => input.value));
    const timeout = Number(form.elements.timeoutSeconds.value) || 120;
    const retries = Number(form.elements.retries.value) || 0;
    const concurrency = Number(form.elements.concurrency.value) || 1;
    const plan = await loadPlan(form.elements.profile.value, timeout, retries, concurrency);
    const sharesSelection = plan.checks.some((check) => previouslySelected.has(check.name));
    const selected = sharesSelection ? previouslySelected : null;
    const list = $('#profile-check-list', form);
    if (list) list.innerHTML = profileCheckMarkup(plan.checks, selected);
    const count = $('#profile-check-count', form);
    if (count) count.textContent = plan.total + ' discovered check(s) · up to 100 per saved profile';
  }

  async function renderProfiles() {
    const [saved, plan] = await Promise.all([
      api('/api/profiles'),
      loadPlan('standard', 120, 0),
    ]);
    const profiles = saved.profiles || [];
    state.profileList = profiles;
    state.approvalRequired = plan.approvalRequired === true;
    pageContent.innerHTML = pageHeader(
      '03 / REUSABLE WORKFLOWS',
      'Save the way your team verifies.',
      'Create named, repeatable check packs from checks FORGE actually discovered in this workspace. Profiles are stored locally and shared by the GUI, CLI and Python SDK.'
    ) + '<section class="content-grid"><div class="stack">'
      + '<section class="panel"><div class="eyebrow">PROFILE BUILDER · ' + plan.total + ' AVAILABLE CHECKS</div><h2>' + (state.profileEditName ? 'Edit a reusable profile' : 'Create a reusable profile') + '</h2>'
      + '<form id="execution-profile-form" class="settings-form"><div class="form-grid">'
      + '<label>PROFILE NAME<input name="name" required maxlength="48" pattern="[A-Za-z0-9][A-Za-z0-9._\\x2d]{0,47}" placeholder="pre-merge" ' + (state.profileEditName ? 'readonly' : '') + '></label>'
      + '<label>BASE CHECK PACK<select name="profile"><option value="quick">Quick</option><option value="standard" selected>Standard</option><option value="release">Release</option></select></label>'
      + '<label>TIMEOUT (SECONDS)<input name="timeoutSeconds" type="number" min="1" max="1800" value="120" required></label>'
      + '<label>RETRIES<input name="retries" type="number" min="0" max="3" value="0" required></label>'
      + '<label>PARALLEL WORKERS<input name="concurrency" type="number" min="1" max="8" value="1" required><small>Maximum checks running at once</small></label>'
      + '</div><label>DESCRIPTION<input name="description" maxlength="240" placeholder="Fast checks before opening a pull request"></label>'
      + '<div class="form-actions"><strong class="eyebrow">CHECK SELECTION</strong><span class="muted" id="profile-check-count">' + plan.total + ' discovered check(s) · up to 100 per saved profile</span>'
      + '<button class="button button-quiet" type="button" data-action="profile-select-all">SELECT ALL</button></div>'
      + '<div class="plan-check-list" id="profile-check-list">' + profileCheckMarkup(plan.checks) + '</div>'
      + '<div class="form-actions"><span class="muted">Profiles are local to this workspace · maximum ' + saved.maximumProfiles + '</span><button class="button button-quiet" type="button" data-action="cancel-profile-edit" ' + (state.profileEditName ? '' : 'hidden') + '>CANCEL EDIT</button><button class="button button-primary" type="submit">' + (state.profileEditName ? 'UPDATE PROFILE ↗' : 'SAVE EXECUTION PROFILE ↗') + '</button></div></form></section>'
      + '</div><div class="stack">' + panel('Saved workflows', 'LOCAL PROFILE LIBRARY', profiles.length
        ? '<div class="row-list">' + profiles.map((profile) => '<article class="trace-row profile-row"><div class="trace-row-main"><strong>' + escapeHtml(profile.name) + '</strong><small>' + escapeHtml(profile.description || 'No description') + '</small><small>' + escapeHtml(profile.profile.toUpperCase()) + ' · ' + profile.only.length + ' checks · ' + profile.timeoutSeconds + 's timeout · ' + profile.retries + ' retries · ' + (profile.concurrency || 1) + ' worker(s)</small><small>Updated ' + escapeHtml(formatDate(profile.updatedAt)) + '</small></div><div class="profile-actions"><button class="button button-primary" type="button" data-action="edit-profile" data-name="' + escapeHtml(profile.name) + '">EDIT</button><button class="button button-primary" type="button" data-action="run-profile" data-name="' + escapeHtml(profile.name) + '">RUN ↗</button><button class="button button-quiet" type="button" data-action="delete-profile" data-name="' + escapeHtml(profile.name) + '">DELETE</button></div></article>').join('') + '</div>'
        : emptyState('No saved profiles yet', 'Create a named check pack on the left. You can then run it consistently from this page, the forge CLI or Python SDK.'))
      + panel('Shared control surface', 'ONE PROFILE · THREE INTERFACES', '<div class="info-table"><div><small>CONTROL CENTER</small><strong>Save, edit and run</strong></div><div><small>NODE CLI</small><strong>forge profiles list / run</strong></div><div><small>PYTHON SDK</small><strong>save_execution_profile()</strong></div><div><small>STORAGE</small><strong>.forge/profiles.json</strong></div></div><p class="muted">A profile contains only selected discovered check identifiers and bounded execution settings. Commands are always regenerated by FORGE; saved profiles cannot inject shell commands.</p>') + '</div></section>';
  }


  async function editSavedProfile(name) {
    const profile = state.profileList.find((item) => item.name === name);
    if (!profile) throw new Error('Saved profile not found. Refresh the page and try again.');
    const form = $('#execution-profile-form');
    if (!form) throw new Error('Execution profile form is unavailable.');
    form.elements.name.value = profile.name;
    form.elements.name.readOnly = true;
    form.elements.description.value = profile.description || '';
    form.elements.profile.value = profile.profile;
    form.elements.timeoutSeconds.value = String(profile.timeoutSeconds);
    form.elements.retries.value = String(profile.retries);
    form.elements.concurrency.value = String(profile.concurrency || 1);
    await refreshProfileChecks(form);
    const available = new Set($$('input[name="profile-check"]', form).map((input) => input.value));
    const missing = profile.only.filter((check) => !available.has(check));
    if (missing.length) {
      notify('This profile contains checks no longer discovered in its base profile: ' + missing.join(', ') + '. They will be omitted from the updated selection.', 'error');
    }
    $$('input[name="profile-check"]', form).forEach((input) => {
      input.checked = profile.only.includes(input.value);
    });
    state.profileEditName = profile.name;
    form.closest('.panel').querySelector('h2').textContent = 'Edit ' + profile.name;
    form.querySelector('[type="submit"]').textContent = 'UPDATE PROFILE ↗';
    $('[data-action="cancel-profile-edit"]', form).hidden = false;
    form.elements.name.focus();
  }
  async function cancelProfileEdit() {
    state.profileEditName = null;
    await renderProfiles();
    notify('Profile edit cancelled.');
  }

  async function saveExecutionProfile(event) {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Execution profile form is unavailable.');
    const data = new FormData(form);
    const only = $$('input[name="profile-check"]:checked', form).map((input) => input.value);
    if (!only.length) throw new Error('Select at least one discovered check.');
    if (only.length > 100) throw new Error('A saved execution profile can include at most 100 checks.');
    const name = String(data.get('name') || '');
    const exists = state.profileList.some((profile) => profile.name === name);
    if (exists && state.profileEditName !== name
      && !window.confirm('A profile named "' + name + '" already exists. Replace its settings?')) return;
    const result = await api('/api/profiles', {
      method: 'POST',
      body: {
        name,
        description: String(data.get('description') || ''),
        profile: String(data.get('profile') || 'standard'),
        timeoutSeconds: Number(data.get('timeoutSeconds')),
        retries: Number(data.get('retries')),
        concurrency: Number(data.get('concurrency')),
        only,
      },
    });
    state.profileEditName = null;
    notify('Execution profile "' + result.profile.name + '" saved.');
    await renderProfiles();
  }

  async function runSavedProfile(name) {
    if (!window.confirm('Run the saved "' + name + '" profile against the selected workspace? This executes its discovered project checks.')) return;
    const result = await api('/api/verification-runs', {
      method: 'POST',
      body: { profileName: name, ...(state.approvalRequired ? { approvalGranted: true } : {}) },
    });
    state.currentRun = result.run;
    state.activeRunId = result.run.id;
    navigate('execution');
    pollRun(result.run.id);
    notify('Saved profile queued for execution.');
  }

  async function deleteSavedProfile(name) {
    if (!window.confirm('Delete the saved execution profile "' + name + '"?')) return;
    await api('/api/profiles/' + encodeURIComponent(name), { method: 'DELETE' });
    notify('Execution profile deleted.');
    await renderProfiles();
  }

  async function startVerification() {
    const form = $('#planner-form');
    const profile = form ? form.elements.profile.value : 'standard';
    const timeoutSeconds = form ? Number(form.elements.timeout.value) : 120;
    const retries = form ? Number(form.elements.retries.value) : 0;
    const concurrency = form ? Number(form.elements.concurrency.value) : 1;
    const selected = $$('input[name="selected-check"]:checked').map((input) => input.value);
    const approvalRequired = state.plan?.approvalRequired === true;
    if (!selected.length) {
      notify('Select at least one check before executing.', 'error');
      return;
    }
    const button = $('[data-action="run-plan"]');
    if (button) { button.disabled = true; button.textContent = 'VALIDATING PLAN…'; }
    try {
      const previewQuery = new URLSearchParams({
        profile,
        timeout: String(timeoutSeconds),
        retries: String(retries),
        concurrency: String(concurrency),
        only: selected.join(','),
      });
      const preview = await api('/api/plan?' + previewQuery);
      const prerequisites = preview.prerequisiteChecks || [];
      if (prerequisites.length && !window.confirm(
        'The selected checks require prerequisite checks that are not selected:\n\n'
        + prerequisites.join('\n')
        + '\n\nFORGE will run these first and will only continue when their dependencies allow it. Continue?'
      )) return;
      if (approvalRequired && !window.confirm(
        'This workspace requires a manual approval checkpoint. Approve the full reviewed run of '
        + preview.checks.length + ' check(s), including ' + prerequisites.length
        + ' automatically included prerequisite(s), and configured hooks?'
      )) return;
      if (button) button.textContent = 'QUEUING EXECUTION…';
      const result = await api('/api/verification-runs', {
        method: 'POST',
        body: {
          profile, timeoutSeconds, retries, concurrency, only: selected.join(','),
          ...(approvalRequired ? { approvalGranted: true } : {}),
        },
      });
      state.aiPlanDraft = null;
      state.currentRun = result.run;
      state.activeRunId = result.run.id;
      state.planner = { profile, timeout: timeoutSeconds, retries, concurrency };
      navigate('execution');
      pollRun(result.run.id);
      notify('Execution queued on this machine.');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      if (button) { button.disabled = false; button.textContent = 'RUN SELECTED CHECKS ↗'; }
    }
  }

  async function renderExecution() {
    const runs = await api('/api/verification-runs');
    const current = state.activeRunId
      ? (runs.runs || []).find((run) => run.id === state.activeRunId)
      : (runs.runs || [])[0];
    state.currentRun = current || null;
    if (current && ['queued', 'running', 'cancelling'].includes(current.status)) {
      state.activeRunId = current.id;
      schedulePoll(current.id);
    }
    const run = current;
    const counts = run ? [
      ['CHECKS', run.total, 'teal'],
      ['PASSED', run.passed, 'green'],
      ['FAILED', run.failed + run.errors, 'red'],
      ['QUALITY SCORE', run.evaluation?.score === undefined ? '—' : run.evaluation.score + '/100', 'amber'],
    ] : [['CHECKS', '—', 'teal'], ['PASSED', '—', 'green'], ['FAILED', '—', 'red'], ['QUALITY SCORE', '—', 'amber']];
    pageContent.innerHTML = pageHeader('03 / ENGINE', 'Execution engine', 'Discover → infer → execute → evaluate → trace. Deployment is a separate protected release operation.', '<a href="/planner" class="button button-secondary" data-route="/planner">NEW EXECUTION ↗</a>')
      + '<div class="pipeline-strip">' + stageItems(run) + '</div>'
      + '<section class="metric-grid compact">' + counts.map(([label, value, tone]) => '<article class="metric-card">' + iconBox('◈', tone) + '<div><small>' + label + '</small><strong>' + escapeHtml(value) + '</strong></div></article>').join('') + '</section>'
      + '<section class="content-grid"><div class="stack">' + panel('Execution run', run ? run.id : 'No execution selected', run ? '<div class="run-overview"><div>' + badge(run.status, run.status.toUpperCase()) + ' <span class="muted">' + escapeHtml(run.kind === 'script' ? 'Project script: ' + run.scriptName : run.profile) + '</span></div><div class="run-progress"><i style="width:' + Math.round((run.completed / Math.max(1, run.total)) * 100) + '%"></i></div><div class="run-stats"><span>' + run.completed + '/' + run.total + ' complete</span><span>' + (run.concurrency || 1) + ' worker(s) max</span><span>ACTIVE: ' + escapeHtml((run.activeChecks || []).join(', ') || 'none') + '</span><span>' + escapeHtml(run.startedAt ? formatDate(run.startedAt) : 'Queued') + '</span></div></div><div class="row-list">' + run.checks.map((check) => '<div class="run-check"><span class="check-state ' + escapeHtml(check.status) + '">' + (check.status === 'passed' ? '✓' : check.status === 'failed' || check.status === 'error' ? '×' : check.status === 'running' ? '◌' : '·') + '</span><div><strong>' + escapeHtml(check.name) + '</strong><small>' + escapeHtml(check.error || check.errorCode || (check.durationMs ? (check.durationMs / 1000).toFixed(2) + 's' : check.status)) + '</small></div>' + badge(check.status) + '</div>').join('') + '</div><div class="form-actions">' + (['queued', 'running', 'cancelling'].includes(run.status) ? '<button class="button button-danger" data-action="cancel-run" data-id="' + escapeHtml(run.id) + '">CANCEL RUN</button>' : '') + (run.traceId ? '<button class="button button-secondary" data-action="open-trace" data-id="' + escapeHtml(run.traceId) + '">INSPECT TRACE ↗</button>' : '') + '</div>' : emptyState('No execution history', 'Build a plan and start your first verification run.', '<a class="button button-primary button-small" href="/planner" data-route="/planner">OPEN VERIFY PLANNER</a>'))
      + panel('Run evaluation', 'QUALITY GATE', run?.evaluation ? '<div class="score-view"><strong>' + run.evaluation.score + '<small>/100</small></strong><div>' + badge(run.evaluation.verdict, run.evaluation.verdict.toUpperCase()) + '<p>' + escapeHtml(run.evaluation.counts.passed + ' passed · ' + run.evaluation.counts.failed + ' failed · ' + run.evaluation.counts.errors + ' errors · ' + run.evaluation.counts.skipped + ' skipped') + '</p><small>' + escapeHtml(run.evaluation.qualityGate ? 'Every selected check passed.' : 'The quality gate is not satisfied.') + '</small></div></div>' : '<p class="panel-copy">Evaluation appears as the engine completes its checks.</p>') + '</div><div class="stack">'
      + panel('Recent executions', 'LOCAL RUN HISTORY', (runs.runs || []).length ? '<div class="row-list">' + runs.runs.map((item) => '<button class="trace-row" type="button" data-action="select-run" data-id="' + escapeHtml(item.id) + '"><span><strong>' + escapeHtml(item.kind === 'script' ? item.scriptName : item.profile) + '</strong><small>' + escapeHtml(item.id) + '</small></span>' + badge(item.status) + '</button>').join('') + '</div>' : emptyState('Nothing has run yet', 'Completed executions and scripts will appear here.'))
      + panel('What happens next?', 'LIFECYCLE', '<p class="panel-copy">The engine records every check result, evaluates a quality gate and writes a correlated trace under <code>.forge/traces/</code>. This screen never deploys a release automatically.</p><a href="/deployments" data-route="/deployments" class="text-link">DEPLOYMENT READINESS ↗</a>') + '</div></section>';
  }

  function schedulePoll(id) {
    window.clearTimeout(state.runTimer);
    state.runTimer = window.setTimeout(() => pollRun(id), 900);
  }

  async function pollRun(id) {
    try {
      const result = await api('/api/verification-runs/' + encodeURIComponent(id));
      state.currentRun = result.run;
      if (routeName() === 'execution') await renderExecution();
      if (['queued', 'running', 'cancelling'].includes(result.run.status)) schedulePoll(id);
      else {
        state.activeRunId = null;
        notify('Execution finished: ' + result.run.status.toUpperCase(),
          result.run.status === 'passed' ? 'success' : 'error');
      }
    } catch (error) {
      if (error.status !== 401) notify(error.message, 'error');
    }
  }

  function traceComparisonMarkup(comparison) {
    if (!comparison) return emptyState('Choose two runs', 'Compare a previous baseline with a candidate run to identify regressions and improvements.');
    const metric = (value, suffix = '') => value === null || value === undefined ? '—' : escapeHtml(value + suffix);
    const rows = (items, stateLabel, css) => items.length
      ? items.map((item) => '<div class="comparison-check ' + css + '"><span>' + escapeHtml(stateLabel) + '</span><strong>' + escapeHtml(item.name) + '</strong><small>'
        + escapeHtml(item.previous?.status || '—') + ' → ' + escapeHtml(item.current?.status || '—') + '</small></div>').join('')
      : '<div class="comparison-empty">None</div>';
    return '<div class="comparison-summary">'
      + '<div><small>QUALITY SCORE</small><strong>' + metric(comparison.candidate.score, '/100') + '</strong><span class="' + (comparison.scoreDelta > 0 ? 'positive' : comparison.scoreDelta < 0 ? 'negative' : 'neutral') + '">'
      + (comparison.scoreDelta > 0 ? '+' : '') + metric(comparison.scoreDelta) + ' pts</span></div>'
      + '<div><small>RUNTIME DELTA</small><strong>' + metric(comparison.durationDeltaMs, ' ms') + '</strong><span>Candidate − baseline</span></div>'
      + '<div><small>CHECK REGRESSIONS</small><strong>' + comparison.summary.regressions + '</strong><span>' + comparison.summary.improvements + ' improvements</span></div>'
      + '</div>'
      + '<div class="' + (comparison.gatePassed ? 'comparison-stable' : 'comparison-alert') + '">'
      + (comparison.gatePassed ? 'REGRESSION BUDGETS PASSED' : 'REGRESSION BUDGET EXCEEDED')
      + ' · Allowed regressions: ' + comparison.thresholds.maxRegressions
      + ' · score drop: ' + comparison.thresholds.maxScoreDrop + ' pts'
      + ' · runtime increase: ' + comparison.thresholds.maxRuntimeIncreasePercent + '%</div>'
      + (comparison.thresholdViolations.length ? '<div class="comparison-threshold-violations">'
        + comparison.thresholdViolations.map((item) => '<div class="comparison-check regression"><span>EXCEEDED</span><strong>' + escapeHtml(item.id) + '</strong><small>' + escapeHtml(item.detail) + '</small></div>').join('')
        + '</div>' : '')
      + '<div class="comparison-check-groups">'
      + '<section><h3>Regressions</h3>' + rows(comparison.regressions, 'REGRESSED', 'regression') + '</section>'
      + '<section><h3>Improvements</h3>' + rows(comparison.improvements, 'IMPROVED', 'improvement') + '</section>'
      + '<section><h3>Added checks</h3>' + (comparison.added.length ? comparison.added.map((item) => '<div class="comparison-check added"><span>ADDED</span><strong>' + escapeHtml(item.name) + '</strong><small>' + escapeHtml(item.current.status) + '</small></div>').join('') : '<div class="comparison-empty">None</div>') + '</section>'
      + '<section><h3>Removed checks</h3>' + (comparison.removed.length ? comparison.removed.map((item) => '<div class="comparison-check removed"><span>REMOVED</span><strong>' + escapeHtml(item.name) + '</strong><small>' + escapeHtml(item.previous.status) + '</small></div>').join('') : '<div class="comparison-empty">None</div>') + '</section>'
      + '</div>';
  }

  async function compareTraceRuns() {
    const baseline = $('#trace-baseline')?.value || '';
    const candidate = $('#trace-candidate')?.value || '';
    if (!baseline || !candidate) {
      notify('At least two completed traces are required for comparison.', 'error');
      return;
    }
    if (baseline === candidate) {
      notify('Choose two different trace runs.', 'error');
      return;
    }
    const button = $('[data-action="compare-traces"]');
    if (button) { button.disabled = true; button.textContent = 'COMPARING…'; }
    try {
      const readBudget = (selector, fallback, maximum, label) => {
        const raw = $(selector)?.value;
        const value = raw === '' || raw === undefined ? fallback : Number(raw);
        if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
          throw new Error(label + ' must be a whole number from 0 to ' + maximum + '.');
        }
        return value;
      };
      const query = new URLSearchParams({
        baseline,
        candidate,
        maxRegressions: String(readBudget('#trace-max-regressions', 0, 1000, 'Maximum regressions')),
        maxScoreDrop: String(readBudget('#trace-max-score-drop', 0, 100, 'Maximum score drop')),
        maxRuntimeIncreasePercent: String(readBudget('#trace-max-runtime-increase', 100, 10000, 'Maximum runtime increase')),
      });
      const result = await api('/api/traces/compare?' + query.toString());
      state.traceComparison = result.comparison;
      const output = $('#trace-comparison-result');
      if (output) output.innerHTML = traceComparisonMarkup(state.traceComparison);
    } catch (error) {
      notify(error.message || 'Trace comparison failed.', 'error');
    } finally {
      const current = $('[data-action="compare-traces"]');
      if (current) { current.disabled = false; current.textContent = 'COMPARE RUNS ↗'; }
    }
  }

  async function renderTraces() {
    const payload = await api('/api/traces?limit=100');
    state.traces = payload.traces || [];
    const traceOptions = (selectedId) => state.traces.map((trace) =>
      '<option value="' + escapeHtml(trace.traceId) + '" ' + (trace.traceId === selectedId ? 'selected' : '') + '>'
      + escapeHtml(trace.traceId.slice(0, 18) + '… · ' + trace.status + ' · ' + (trace.score === null ? '—' : trace.score + '/100'))
      + '</option>').join('');
    const baselineDefault = state.traces[1]?.traceId || '';
    const candidateDefault = state.traces[0]?.traceId || '';
    pageContent.innerHTML = pageHeader('04 / OBSERVABILITY', 'Trace explorer', 'Inspect correlated events, execution timing and quality-gate evaluations. Traces are stored locally under the selected workspace.')
      + '<section class="content-grid"><div class="stack">' + panel('Execution traces', 'LOCAL JSONL HISTORY', '<div class="toolbar"><input id="trace-filter" type="search" placeholder="Filter by trace ID or status…" aria-label="Filter traces"><button class="button button-secondary button-small" data-action="refresh-page">REFRESH ↻</button></div><div id="trace-list" class="row-list">' + (state.traces.length ? state.traces.map((trace) => traceRow(trace)).join('') : '') + '</div>' + (state.traces.length ? '' : emptyState('No traces yet', 'Run the engine to write the first trace.')))
      + panel('Run comparison', 'BASELINE → CANDIDATE', '<div class="trace-compare-controls"><label>BASELINE<select id="trace-baseline">' + traceOptions(baselineDefault) + '</select></label><label>CANDIDATE<select id="trace-candidate">' + traceOptions(candidateDefault) + '</select></label><div class="trace-threshold-controls"><label>MAX REGRESSIONS<input id="trace-max-regressions" type="number" min="0" max="1000" step="1" value="0"></label><label>MAX SCORE DROP<input id="trace-max-score-drop" type="number" min="0" max="100" step="1" value="0"></label><label>MAX RUNTIME RISE %<input id="trace-max-runtime-increase" type="number" min="0" max="10000" step="1" value="100"></label></div><button type="button" class="button button-primary button-small" data-action="compare-traces" ' + (state.traces.length < 2 ? 'disabled' : '') + '>COMPARE RUNS ↗</button></div><div id="trace-comparison-result">' + traceComparisonMarkup(state.traceComparison) + '</div>')
      + '</div><div class="stack">' + panel('Trace detail', 'EVENT INSPECTOR', '<div id="trace-detail">' + emptyState('Choose a trace', 'Select a trace from the list to inspect its ordered events and evaluation.') + '</div>')
      + panel('Storage location', 'PROJECT EVIDENCE', '<code class="path-code">' + escapeHtml(state.settings.workspacePath) + '/.forge/traces/</code><p class="panel-copy">Trace files are append-only JSONL records, size-limited and correlated by a unique run ID.</p>') + '</div></section>';
  }

  async function openTrace(id) {
    try {
      const result = await api('/api/traces/' + encodeURIComponent(id));
      if (routeName() !== 'traces') navigate('traces');
      const trace = result.trace;
      const detail = $('#trace-detail');
      if (!detail) return;
      detail.innerHTML = '<div class="trace-meta">' + badge(trace.status, trace.status.toUpperCase())
        + '<strong>' + escapeHtml(trace.traceId) + '</strong><small>Started ' + escapeHtml(formatDate(trace.startedAt)) + '</small></div>'
        + (trace.evaluation ? '<div class="score-inline"><strong>' + trace.evaluation.score + '/100</strong><span>' + escapeHtml(trace.evaluation.verdict) + '</span></div>' : '')
        + '<div class="form-actions"><button type="button" class="button button-secondary button-small" data-action="export-trace" data-id="' + escapeHtml(trace.traceId) + '" data-format="json">EXPORT JSON</button><button type="button" class="button button-secondary button-small" data-action="export-trace" data-id="' + escapeHtml(trace.traceId) + '" data-format="csv">EXPORT CSV</button><button type="button" class="button button-secondary button-small" data-action="export-trace" data-id="' + escapeHtml(trace.traceId) + '" data-format="junit">EXPORT JUNIT</button></div>'
        + '<div class="event-stream">' + trace.events.map((event) => '<div class="event-row"><time>' + escapeHtml(new Date(event.timestamp).toLocaleTimeString()) + '</time><div><strong>' + escapeHtml(event.type) + '</strong><small>' + escapeHtml(JSON.stringify(event.data || {})) + '</small></div></div>').join('') + '</div>';
      detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (error) { notify(error.message, 'error'); }
  }

  async function renderDeployments() {
    const [plan, candidatePlan, history] = await Promise.all([
      api('/api/deployment/plan'),
      api('/api/deployment/candidate-plan'),
      api('/api/deployment/candidates'),
    ]);
    const readyCount = plan.checks.filter((item) => item.status === 'ready' || item.status === 'configured').length;
    const candidateReady = candidatePlan.ready;
    const candidates = history.candidates || [];
    const targetMatrix = (plan.targets || []).map((target) => {
      const stateLabel = target.status === 'ready' ? 'READY'
        : target.status === 'pending' ? 'AWAITING APPROVAL / CONFIGURATION' : 'BLOCKED';
      const detailRows = [
        ...target.blockers.map((gate) => ({ ...gate, state: 'blocked' })),
        ...target.pending.map((gate) => ({ ...gate, state: 'pending' })),
      ].map((gate) => '<div class="readiness-row"><span class="readiness-mark '
        + (gate.state === 'blocked' ? 'bad' : 'warning') + '">' + (gate.state === 'blocked' ? '×' : '…')
        + '</span><div><strong>' + escapeHtml(gate.label) + '</strong><small>' + escapeHtml(gate.detail)
        + '</small></div>' + badge(gate.state, gate.state.toUpperCase()) + '</div>').join('');
      return '<article class="target-readiness-card"><div class="target-readiness-heading"><div><strong>'
        + escapeHtml(target.name) + '</strong><small>' + escapeHtml(target.description) + '</small></div>'
        + badge(target.status, stateLabel) + '</div><div class="target-readiness-score"><strong>'
        + target.readyGateCount + '/' + target.gateCount + '</strong><span>local gates ready</span></div>'
        + (detailRows ? '<div class="readiness-list">' + detailRows + '</div>'
          : '<p class="panel-copy">All local gates are ready; publication still requires the protected human approval workflow.</p>')
        + '<small class="muted">PREFLIGHT ONLY · NO PUBLISH · HUMAN APPROVAL REQUIRED</small></article>';
    }).join('');
    const candidateHistory = candidates.length ? '<div class="candidate-history">' + candidates.map((candidate) => {
      const live = state.candidateVerifications[candidate.candidateId];
      const verification = live?.verification || candidate.lastVerification || null;
      const verifiedLabel = live?.checking ? 'VERIFYING…'
        : verification?.valid === true ? 'INTEGRITY VERIFIED'
          : verification?.valid === false ? 'VERIFICATION FAILED' : 'NOT VERIFIED';
      const verificationStatus = live?.checking ? 'pending'
        : verification?.valid === true ? 'ready'
          : verification?.valid === false ? 'blocked' : 'pending';
      const checksSummary = verification
        ? verification.checks.filter((check) => check.status === 'passed').length + '/'
          + verification.checks.length + ' checks passed · ' + formatDate(verification.checkedAt)
        : 'No verification record yet';
      const verificationDetails = verification?.checks?.length
        ? '<details class="candidate-verification-details"><summary>VIEW ' + verification.checks.length + ' INTEGRITY CHECKS</summary>'
          + '<div class="readiness-list">' + verification.checks.map((check) =>
            '<div class="readiness-row"><span class="readiness-mark ' + (check.status === 'passed' ? 'ok' : 'bad') + '">'
            + (check.status === 'passed' ? '✓' : '×') + '</span><div><strong>' + escapeHtml(check.id) + '</strong><small>'
            + escapeHtml(check.detail) + '</small></div>' + badge(check.status, check.status.toUpperCase()) + '</div>').join('')
          + '</div></details>'
        : '';
      return '<article class="candidate-history-row"><div><strong>FORGE ' + escapeHtml(candidate.package?.version || 'Unknown version')
        + '</strong><small>' + escapeHtml(candidate.generatedAt || 'Timestamp unavailable') + ' · '
        + escapeHtml(typeof candidate.source?.commit === 'string' ? candidate.source.commit.slice(0, 8) : 'commit unavailable')
        + ' · ' + candidate.artifacts.length + ' artifact(s)</small><span>' + candidate.artifacts.map((artifact) =>
          escapeHtml(artifact.name) + ' · SHA-256 ' + escapeHtml(artifact.sha256.slice(0, 16)) + '…').join('<br>')
        + '</span><small>' + escapeHtml(checksSummary) + '</small>' + verificationDetails
        + '</div><div>' + badge('pending', candidate.signed ? 'SIGNED' : 'UNSIGNED')
        + '<small>Not published</small><button type="button" class="button button-secondary button-small" data-action="verify-candidate" data-id="'
        + escapeHtml(candidate.candidateId) + '">' + (live?.checking ? 'VERIFYING…' : 'VERIFY ARTIFACTS') + '</button>'
        + badge(verificationStatus, verifiedLabel) + '</div></article>';
    }).join('') + '</div>'
      : emptyState('No local candidates yet', 'A candidate will appear here after the local quality gate passes and you approve a build.');
    pageContent.innerHTML = pageHeader('05 / RELEASE ENGINEERING', 'Release readiness dashboard', 'Build reproducible local release candidates, inspect checksums and preserve the signed publication path behind protected approval.')
      + '<section class="panel deployment-hero"><div><div class="eyebrow">PUBLICATION PREFLIGHT / NO PUBLISH</div><h2>' + (plan.ready ? 'Ready for human review.' : 'Public promotion is currently blocked.') + '</h2><p>' + escapeHtml(plan.nextAction) + '</p></div><div class="preflight-score"><strong>' + readyCount + '/' + plan.checks.length + '</strong><small>READY / CONFIGURED GATES</small><span>' + badge(plan.ready ? 'ready' : 'blocked', plan.ready ? 'READY' : 'BLOCKED') + '</span></div></section>'
      + '<section class="content-grid"><div class="stack">'
      + panel('Local release candidate', 'BUILD / VERIFY / REVIEW', '<div class="candidate-build-status"><div><strong>' + (candidateReady ? 'Local build gates passed' : 'Candidate build blocked')
        + '</strong><p>' + escapeHtml(candidatePlan.nextAction) + '</p></div>' + badge(candidateReady ? 'ready' : 'blocked', candidateReady ? 'BUILD READY' : 'BLOCKED') + '</div>'
        + '<div class="readiness-list">' + candidatePlan.checks.map((item) => '<div class="readiness-row"><span class="readiness-mark ' + (item.status === 'ready' ? 'ok' : 'bad') + '">' + (item.status === 'ready' ? '✓' : '×') + '</span><div><strong>' + escapeHtml(item.label) + '</strong><small>' + escapeHtml(item.detail) + '</small></div><span>' + badge(item.status, item.status.toUpperCase()) + '</span></div>').join('') + '</div>'
        + '<div class="candidate-build-actions"><button type="button" class="button button-primary" data-action="build-candidate" '
        + (!candidateReady || state.buildingCandidate ? 'disabled' : '') + '>' + (state.buildingCandidate ? 'BUILDING CANDIDATE…' : 'BUILD LOCAL CANDIDATE ↗') + '</button>'
        + '<span class="muted">Runs npm pack with lifecycle scripts disabled; builds a Debian package on Linux when available. No signing, tag, upload or publication is performed.</span></div>')
      + panel('Recent local candidates', 'ARTIFACT HISTORY', candidateHistory)
      + '</div><div class="stack">'
      + panel('Deployment target matrix', 'TARGET-SCOPED PREFLIGHT / NO PUBLISH', '<div class="target-readiness-grid">' + (targetMatrix || emptyState('No target gates available', 'The deployment engine did not return any target profiles.')) + '</div>')
      + panel('GitHub deployment history', 'READ-ONLY LIVE STATUS', '<div class="github-deployment-toolbar"><span class="muted">Fetches the latest deployments from the detected public GitHub origin. This is read-only and never starts a workflow.</span><button class="button button-secondary button-small" type="button" data-action="refresh-github-deployments" ' + (state.refreshingGitHubDeployments ? 'disabled' : '') + '>' + (state.refreshingGitHubDeployments ? 'REFRESHING…' : 'REFRESH STATUS ↻') + '</button></div>'
        + (state.githubDeployments === null
          ? emptyState('Deployment status not loaded', 'Use Refresh status to query GitHub. No external request is made when this page opens.')
          : state.githubDeployments.available
            ? '<div class="github-deployment-list">' + (state.githubDeployments.deployments.length
              ? state.githubDeployments.deployments.map((item) => '<article class="github-deployment-row"><div><strong>' + escapeHtml(item.environment.toUpperCase()) + '</strong><small>' + escapeHtml(item.ref || 'ref unavailable') + ' · ' + escapeHtml(item.sha ? item.sha.slice(0, 12) : 'commit unavailable') + '</small><p>' + escapeHtml(item.latestStatus?.description || item.statusError || item.description || 'No status description') + '</p><small>' + escapeHtml(item.latestStatus?.updatedAt || item.updatedAt || item.createdAt || 'Timestamp unavailable') + '</small></div><div>' + badge(item.latestStatus?.state || 'unknown', (item.latestStatus?.state || 'NO STATUS').replaceAll('_', ' ').toUpperCase()) + (item.production ? '<small>PRODUCTION</small>' : item.transient ? '<small>TRANSIENT</small>' : '') + '</div></article>').join('')
              : emptyState('No GitHub deployments', 'No deployment records were returned for the detected repository.'))
              + '<a class="text-link" href="' + escapeHtml(state.githubDeployments.detailsUrl) + '" target="_blank" rel="noreferrer">OPEN GITHUB DEPLOYMENTS ↗</a>'
              + '<small class="muted">Fetched ' + escapeHtml(state.githubDeployments.fetchedAt) + ' · read-only API · no workflow dispatch or publication</small></div>'
            : emptyState('GitHub deployment history unavailable', escapeHtml(state.githubDeployments.reason || 'No GitHub origin was detected.'))))
      + panel('GitHub Actions workflow history', 'CI RUN / BRANCH / CONCLUSION',
        state.githubDeployments === null
          ? emptyState('Workflow history not loaded', 'Refresh GitHub status to read recent workflow runs.')
          : state.githubDeployments.workflowRuns?.length
            ? '<div class="github-workflow-list">' + state.githubDeployments.workflowRuns.map((run) => '<article class="github-workflow-row"><div><strong>' + escapeHtml(run.name) + '</strong><small>' + escapeHtml(run.branch || 'branch unavailable') + ' · ' + escapeHtml(run.event || 'event unavailable') + ' · ' + escapeHtml(run.sha ? run.sha.slice(0, 12) : 'commit unavailable') + '</small><p>' + escapeHtml(run.workflow || 'Workflow file unavailable') + '</p><small>' + escapeHtml(run.updatedAt || run.createdAt || 'Timestamp unavailable') + (run.attempt > 1 ? ' · attempt ' + run.attempt : '') + '</small></div><div>' + badge(run.conclusion || run.status, (run.conclusion || run.status || 'unknown').replaceAll('_', ' ').toUpperCase()) + '<a class="text-link" href="' + escapeHtml(run.detailsUrl) + '" target="_blank" rel="noreferrer">OPEN RUN ↗</a></div></article>').join('') + '</div>'
            : emptyState('No recent workflow runs', escapeHtml(state.githubDeployments.actionsError || 'No GitHub Actions runs were returned.')))
      + panel('Release gate status', 'CONFIGURATION / HUMAN APPROVAL', '<div class="readiness-list">' + plan.checks.map((item) => '<div class="readiness-row"><span class="readiness-mark ' + (item.status === 'ready' ? 'ok' : item.status === 'pending' || item.status === 'configured' ? 'warning' : 'bad') + '">' + (item.status === 'ready' ? '✓' : item.status === 'configured' ? '◇' : item.status === 'pending' ? '…' : '×') + '</span><div><strong>' + escapeHtml(item.label) + '</strong><small>' + escapeHtml(item.detail) + '</small></div><span>' + badge(item.status, item.status.toUpperCase()) + '</span></div>').join('') + '</div>')
      + panel('APT archive status', 'SIGNED DISTRIBUTION', '<div class="apt-status"><span class="status-pulse"></span><div><strong>' + (plan.checks.find((item) => item.id === 'apt-key')?.status === 'ready' ? 'APT KEY PINS PUBLISHED' : 'APT REPOSITORY NOT ACTIVE') + '</strong><p>The archive remains disabled until a protected Pages deployment publishes the verified archive key fingerprint and SHA-256 pin.</p></div></div><p class="panel-copy">Local candidate builds never change public repository metadata or bypass the signing workflow.</p><a class="text-link" href="https://github.com/NetCore-Technologies/FORGE/actions/workflows/deploy-pages.yml" target="_blank" rel="noreferrer">OPEN PROTECTED PAGES WORKFLOW ↗</a>')
      + panel('Rollback & promotion', 'RELEASE SAFETY', '<p class="panel-copy">A local candidate is unsigned and unpublished. Final promotion requires the reviewed signed tag, checksum/SBOM/provenance verification, a protected release approval, and an approved APT Pages deployment.</p><a class="button button-secondary button-small" href="https://github.com/NetCore-Technologies/FORGE/actions" target="_blank" rel="noreferrer">VIEW WORKFLOWS ↗</a>') + '</div></section>';
  }

  async function verifyCandidate(candidateId) {
    if (state.candidateVerifications[candidateId]?.checking) return;
    state.candidateVerifications[candidateId] = { checking: true, valid: null };
    await renderDeployments();
    try {
      const result = await api('/api/deployment/verify-candidate', {
        method: 'POST',
        body: { candidateId },
      });
      state.candidateVerifications[candidateId] = {
        checking: false,
        valid: result.verification.valid,
        verification: result.verification,
      };
      await renderDeployments();
      notify(result.verification.valid
        ? 'Candidate artifact hashes, SBOM and provenance verified.'
        : 'Candidate verification failed. Inspect the failed checks.', result.verification.valid ? 'success' : 'error');
    } catch (error) {
      state.candidateVerifications[candidateId] = { checking: false, valid: false, error: error.message };
      await renderDeployments();
      notify(error.message || 'Candidate verification failed.', 'error');
    }
  }

  async function buildCandidate() {
    if (state.buildingCandidate) return;
    const confirmed = window.confirm(
      'Build a local FORGE release candidate?\\n\\n'
      + 'This runs npm pack with lifecycle scripts disabled and may build a Debian package. '
      + 'Artifacts are written under dist/candidates/. Nothing will be signed, uploaded, tagged or published.'
    );
    if (!confirmed) return;
    state.buildingCandidate = true;
    await renderDeployments();
    try {
      const result = await api('/api/deployment/build', {
        method: 'POST',
        body: { confirmed: true, includeDebian: true },
      });
      state.buildingCandidate = false;
      await renderDeployments();
      await verifyCandidate(result.candidate.candidateId);
      notify('Local candidate built: ' + result.candidate.outputDirectory);
    } catch (error) {
      state.buildingCandidate = false;
      await renderDeployments();
      notify(error.message || 'Candidate build failed.', 'error');
    }
  }

  async function renderGuardrails() {
    const overview = await api('/api/overview');
    const policy = overview.policy;
    pageContent.innerHTML = pageHeader('06 / AUTOMATION SECURITY', 'Guardrails', 'Manage tool allow/deny patterns for FORGE policy evaluation. Explicit deny rules take precedence over allow rules.')
      + '<section class="content-grid"><div class="stack">' + panel('Policy configuration', 'DEFAULT ' + policy.default.toUpperCase(), '<div class="policy-columns"><div><h3>ALLOW RULES <span>' + policy.allowCount + '</span></h3><div class="rule-list">' + (policy.allow.length ? policy.allow.map((rule) => ruleLine('allow', rule)).join('') : '<p class="muted">No explicit allow rules.</p>') + '</div></div><div><h3>DENY RULES <span>' + policy.denyCount + '</span></h3><div class="rule-list">' + (policy.deny.length ? policy.deny.map((rule) => ruleLine('deny', rule)).join('') : '<p class="muted">No explicit deny rules.</p>') + '</div></div></div>')
      + '<form id="policy-rule-form" class="panel form-panel"><div class="eyebrow">RULE MANAGEMENT</div><h2>Add a rule</h2><div class="form-grid"><label>EFFECT<select name="effect"><option value="deny">Deny</option><option value="allow">Allow</option></select></label><label>TOOL PATTERN<input name="pattern" maxlength="128" pattern="[a-z0-9][a-z0-9\\.\\:\\*\\?\\-]{0,127}" placeholder="filesystem.read" required></label></div><button class="button button-primary" type="submit">ADD POLICY RULE ↗</button></form>'
      + '</div><div class="stack">' + panel('Policy playground', 'EVALUATE A TOOL', '<form id="policy-evaluate-form" class="settings-form"><label>TOOL IDENTIFIER<input name="tool" maxlength="128" value="filesystem.read" required></label><button class="button button-secondary" type="submit">EVALUATE POLICY</button></form><div id="policy-result" class="evaluation-result">' + emptyState('Ready to evaluate', 'Enter a tool identifier to see the effective rule and decision.') + '</div>')
      + panel('Policy scope', 'IMPORTANT', '<p class="panel-copy">This policy is an evaluation and guardrail configuration surface. It does not intercept arbitrary third-party processes or create an operating-system sandbox. Use it alongside least-privilege accounts and operating-system isolation.</p>') + '</div></section>';
  }

  function ruleLine(effect, rule) {
    return '<div class="rule-line"><code>' + escapeHtml(rule) + '</code><button type="button" data-action="remove-policy" data-effect="' + effect + '" data-pattern="' + escapeHtml(rule) + '">REMOVE</button></div>';
  }

  async function evaluatePolicy(tool) {
    const name = tool || ($('#policy-evaluate-form [name="tool"]')?.value || 'filesystem.read');
    const result = await api('/api/policy/evaluate?tool=' + encodeURIComponent(name));
    const target = $('#policy-result');
    if (!target) return;
    target.innerHTML = '<div class="decision ' + escapeHtml(result.decision) + '"><small>POLICY DECISION</small><strong>' + escapeHtml(result.decision.toUpperCase()) + '</strong><span>' + escapeHtml(result.reason) + '</span></div><p class="panel-copy">Matched rule: <code>' + escapeHtml(result.matchedRule || 'No explicit rule') + '</code></p>';
  }

  async function savePolicyRule(effect, operation, pattern) {
    const result = await api('/api/policy/rules', {
      method: 'POST',
      body: { effect, operation, pattern },
    });
    notify(operation === 'add' ? 'Policy rule added.' : 'Policy rule removed.');
    await renderGuardrails();
  }

  async function renderActivity() {
    const overview = await api('/api/overview');
    const events = overview.activity || [];
    pageContent.innerHTML = pageHeader('07 / OBSERVABILITY', 'Activity', 'A local timeline of verification, guardrail and automation events recorded in your workspace.')
      + panel('Recent events', 'PROJECT EVIDENCE', events.length ? '<div class="event-timeline">' + events.map((event) => '<div class="event-row"><time>' + escapeHtml(formatDate(event.timestamp)) + '</time><div><strong>' + escapeHtml(event.type) + ' · ' + escapeHtml(event.status) + '</strong><small>' + escapeHtml(event.detail || event.reason || event.correlationId || 'Local event') + '</small></div>' + badge(event.status) + '</div>').join('') + '</div>' : emptyState('No activity recorded', 'Run a check, evaluate a policy or execute a project script to begin the timeline.'));
  }

  async function renderScripts() {
    const tasks = await api('/api/tasks');
    const runs = await api('/api/verification-runs');
    pageContent.innerHTML = pageHeader('08 / OPERATIONS', 'Project scripts', 'Run scripts defined in your package manifest. FORGE displays the underlying command and requires a separate confirmation before starting a child process.')
      + '<section class="panel"><div class="script-toolbar"><div><div class="eyebrow">' + escapeHtml(tasks.packageManager.toUpperCase()) + ' / PACKAGE SCRIPTS</div><h2>' + tasks.scripts.length + ' runnable script(s)</h2><p>Workspace: <code>' + escapeHtml(tasks.project) + '</code></p></div>' + badge('ready', 'LOCAL EXECUTION') + '</div>'
      + (tasks.scripts.length ? '<div class="script-grid">' + tasks.scripts.map((script) => '<article class="script-card"><div><small>DECLARED SCRIPT</small><h3>' + escapeHtml(script.name) + '</h3><p>' + escapeHtml(script.command) + '</p></div><div class="script-card-footer">' + commandBox(tasks.packageManager + ' run ' + script.name) + '<button type="button" class="button button-secondary button-small" data-action="run-script" data-name="' + escapeHtml(script.name) + '" data-command="' + escapeHtml(tasks.packageManager + ' run ' + script.name) + '">RUN SCRIPT ↗</button></div></article>').join('') + '</div>' : emptyState('No package scripts found', 'The selected workspace has no runnable package.json scripts. Use the verification planner for native language checks.'))
      + '</section><section class="panel"><header class="panel-heading"><div><div class="eyebrow">EXECUTION HISTORY</div><h2>Recent script runs</h2></div></header><div class="row-list">' + (runs.runs || []).filter((run) => run.kind === 'script').map((run) => '<div class="data-row"><span><strong>' + escapeHtml(run.scriptName) + '</strong><small>' + escapeHtml(run.id) + '</small></span>' + badge(run.status) + '</div>').join('') + '</div></section>';
  }

  async function runProjectScript(name, command) {
    const accepted = window.confirm(
      'Run this project script now?\n\n' + command
      + '\n\nThis runs the command declared in package.json with the selected workspace as its working directory. It may modify files or use the network.'
    );
    if (!accepted) return;
    try {
      const result = await api('/api/tasks/run', {
        method: 'POST',
        body: { name, confirmed: true, timeoutSeconds: 600, retries: 0 },
      });
      state.activeRunId = result.run.id;
      state.currentRun = result.run;
      navigate('execution');
      pollRun(result.run.id);
      notify('Project script queued: ' + name);
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  function fileExtensionLabel(extension) {
    const labels = {
      '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.ts': 'TypeScript',
      '.tsx': 'TypeScript', '.jsx': 'JavaScript', '.py': 'Python', '.go': 'Go',
      '.rs': 'Rust', '.java': 'Java', '.md': 'Markdown', '.json': 'JSON', '.yaml': 'YAML',
      '.yml': 'YAML', '.toml': 'TOML', '.html': 'HTML', '.css': 'CSS', '.sh': 'Shell',
      '.ps1': 'PowerShell', '.xml': 'XML', '.sql': 'SQL', '.txt': 'Text',
    };
    return labels[extension] || (extension ? extension.slice(1).toUpperCase() : 'TEXT');
  }

  function renderFilesPage() {
    const explorer = state.fileExplorer;
    if (!explorer) return;
    const directory = explorer.path ? explorer.path + '/' : '';
    const directories = explorer.directories.map((item) =>
      '<button type="button" class="file-tree-row directory" data-action="open-directory" data-path="'
      + escapeHtml(item.path) + '"><span>▰</span><strong>' + escapeHtml(item.name)
      + '</strong><small>FOLDER</small></button>').join('');
    const files = explorer.files.map((item) =>
      '<button type="button" class="file-tree-row file ' + (explorer.file?.path === item.path ? 'selected' : '')
      + '" data-action="open-file" data-path="' + escapeHtml(item.path) + '"><span>◇</span><strong>'
      + escapeHtml(item.name) + '</strong><small>' + escapeHtml(bytes(item.size)) + '</small></button>').join('');
    const parentAction = explorer.parent !== null
      ? '<button type="button" class="button button-quiet button-small" data-action="open-directory" data-path="' + escapeHtml(explorer.parent) + '">↑ UP</button>'
      : '<span class="muted">WORKSPACE ROOT</span>';
    let editor;
    if (!explorer.file) {
      editor = emptyState('Choose a text file', 'Select a file from the workspace tree. FORGE hides credentials, dependency folders, binary files and symlinks.');
    } else {
      const file = explorer.file;
      editor = '<div class="file-editor-header"><div><div class="eyebrow">' + escapeHtml(fileExtensionLabel(file.extension))
        + ' / ' + escapeHtml(bytes(file.size)) + '</div><h3>' + escapeHtml(file.path) + '</h3><small>SHA-256 · '
        + escapeHtml(file.sha256) + '</small></div><div class="file-editor-tools"><button type="button" class="button button-secondary button-small" data-action="review-file-ai">ASK LOCAL AI ✳</button>'
        + badge(explorer.dirty ? 'pending' : 'ready', explorer.dirty ? 'UNSAVED CHANGES' : 'IN SYNC') + '</div></div>'
        + '<textarea id="file-editor" class="file-editor" spellcheck="false" autocapitalize="off" autocomplete="off" '
        + 'aria-label="Edit ' + escapeHtml(file.path) + '">' + escapeHtml(explorer.draft) + '</textarea>'
        + '<div class="file-editor-actions"><span id="file-draft-state" class="muted">'
        + (explorer.dirty ? 'Draft not saved' : 'Original version loaded') + '</span>'
        + '<div><button type="button" class="button button-quiet button-small" data-action="discard-file" '
        + (explorer.dirty ? '' : 'disabled') + '>DISCARD</button> '
        + '<button type="button" id="preview-file" class="button button-secondary button-small" data-action="preview-file" '
        + (explorer.dirty ? '' : 'disabled') + '>PREVIEW DIFF</button> '
        + '<button type="button" id="save-file" class="button button-primary button-small" data-action="save-file" '
        + (explorer.preview && explorer.dirty ? '' : 'disabled') + '>SAVE CHANGES ↗</button></div></div>'
        + (explorer.preview ? '<section class="file-diff"><header><div><div class="eyebrow">CHANGE REVIEW</div><strong>'
          + explorer.preview.changedLines + ' changed line(s)</strong><small>+' + explorer.preview.addedLines
          + ' / −' + explorer.preview.removedLines + '</small></div>' + badge('pending', 'PREVIEW ONLY') + '</header>'
          + '<pre>' + escapeHtml(explorer.preview.diff) + '</pre><p>Saving requires a separate confirmation. The original file hash is checked again before writing.</p></section>' : '')
        + (explorer.aiReview ? '<section class="file-ai-review"><header><div><div class="eyebrow">LOCAL OLLAMA / ADVISORY</div><strong>Review from ' + escapeHtml(explorer.aiReview.model) + '</strong></div>'
          + '<button type="button" class="button button-quiet button-small" data-action="dismiss-file-ai">DISMISS</button></header>'
          + '<pre>' + escapeHtml(explorer.aiReview.response) + '</pre><p>No changes were applied. Review the suggestions, edit the draft yourself, then preview and confirm a save.</p></section>' : '');
    }
    pageContent.innerHTML = pageHeader('14 / PROJECT MAINTENANCE', 'Workspace files', 'Inspect and edit text files in the selected project. Every edit has a diff preview, a version check and a separate save confirmation.')
      + '<section class="file-explorer-grid"><div class="panel file-tree-panel"><header class="panel-heading"><div><div class="eyebrow">PROJECT EXPLORER</div><h2>Workspace tree</h2></div><button class="icon-button" type="button" data-action="refresh-files" title="Refresh folder">↻</button></header>'
      + '<div class="file-current-path"><span>LOCATION</span><code>/' + escapeHtml(directory) + '</code></div>'
      + '<div class="file-tree-toolbar">' + parentAction + '<span class="muted">' + (explorer.directories.length + explorer.files.length) + ' items</span></div>'
      + '<div class="file-tree-list">' + (directories + files || '<div class="muted">This folder is empty.</div>') + '</div>'
      + '<p class="file-tree-footnote">Hidden by policy: credentials, .env files, Git internals, dependency/build output, private keys and symlinks.</p></div>'
      + '<div class="panel file-editor-panel"><header class="panel-heading"><div><div class="eyebrow">TEXT INSPECTOR / EDITOR</div><h2>File workspace</h2></div>'
      + (explorer.file ? badge('ready', 'LOCAL FILE') : '') + '</header>' + editor + '</div></section>';
  }

  async function renderFiles(directoryPath, selectedFilePath) {
    const current = state.fileExplorer;
    if (current?.dirty && (directoryPath !== undefined || selectedFilePath !== undefined)) {
      if (!window.confirm('Discard your unsaved draft and open another folder or file?')) return;
    }
    const targetDirectory = directoryPath === undefined ? (current?.path || '') : directoryPath;
    const listing = await api('/api/files?path=' + encodeURIComponent(targetDirectory));
    const next = {
      ...listing,
      file: null,
      draft: '',
      dirty: false,
      preview: null,
    };
    const requestedFile = selectedFilePath === undefined ? current?.file?.path : selectedFilePath;
    const withinDirectory = (candidate) => !candidate || candidate === listing.path
      || candidate.startsWith(listing.path ? listing.path + '/' : '');
    const canKeep = requestedFile && withinDirectory(requestedFile)
      && listing.files.some((item) => item.path === requestedFile);
    const defaultFile = listing.files.find((item) => item.name.toLowerCase() === 'readme.md')
      || listing.files.find((item) => item.name === 'package.json')
      || listing.files[0];
    const pathToOpen = selectedFilePath === null ? null
      : canKeep ? requestedFile : defaultFile?.path || null;
    state.fileExplorer = next;
    if (pathToOpen) {
      const file = await api('/api/files/read?path=' + encodeURIComponent(pathToOpen));
      next.file = file;
      next.draft = file.content;
    }
    renderFilesPage();
  }

  async function askFileAssistant() {
    const explorer = state.fileExplorer;
    if (!explorer?.file) return;
    try {
      const provider = await api('/api/ai/status');
      if (provider.status !== 'online' || !provider.models.length) {
        notify('Start Ollama locally and install a model before requesting a file review.', 'error');
        return;
      }
      const clipped = explorer.file.content.slice(0, 5600);
      const truncated = explorer.file.content.length > clipped.length;
      const prompt = [
        'Review the following project file for correctness, maintainability, reliability and security issues.',
        'Do not claim to have executed it. Do not apply changes. Give concrete, minimal recommendations and, where useful, show a focused replacement snippet.',
        'File: ' + explorer.file.path,
        truncated ? 'Note: this file was truncated to fit the local review context.' : '',
        '--- FILE CONTENT ---',
        clipped,
        '--- END FILE CONTENT ---',
      ].filter(Boolean).join('\n\n');
      const result = await api('/api/ai/explain', {
        method: 'POST',
        body: { model: provider.models[0].name, prompt },
      });
      explorer.aiReview = {
        model: result.model,
        response: result.response,
        generatedAt: new Date().toISOString(),
      };
      renderFilesPage();
      notify('Local file review completed. No files were changed.');
    } catch (error) {
      notify(error.message || 'Local AI review failed.', 'error');
    }
  }

  async function previewFileEdit() {
    const explorer = state.fileExplorer;
    if (!explorer?.file || !explorer.dirty) return;
    const result = await api('/api/files/preview', {
      method: 'POST',
      body: {
        path: explorer.file.path,
        content: explorer.draft,
        expectedSha256: explorer.file.sha256,
      },
    });
    explorer.preview = result;
    renderFilesPage();
    notify('Diff preview is ready. No file has been changed.');
  }

  async function saveFileEdit() {
    const explorer = state.fileExplorer;
    if (!explorer?.file || !explorer.preview || !explorer.dirty) {
      notify('Preview your changes before saving.', 'error');
      return;
    }
    const accepted = window.confirm(
      'Save the reviewed changes to ' + explorer.file.path + '?\n\n'
      + explorer.preview.addedLines + ' line(s) added, '
      + explorer.preview.removedLines + ' line(s) removed.\n\n'
      + 'FORGE will verify the original SHA-256 before replacing the file.'
    );
    if (!accepted) return;
    const button = $('#save-file');
    if (button) { button.disabled = true; button.textContent = 'SAVING…'; }
    try {
      const result = await api('/api/files/save', {
        method: 'POST',
        body: {
          path: explorer.file.path,
          content: explorer.draft,
          expectedSha256: explorer.file.sha256,
          confirmed: true,
        },
      });
      explorer.file = result.file;
      explorer.draft = result.file.content;
      explorer.dirty = false;
      explorer.preview = null;
      renderFilesPage();
      notify('Saved ' + result.file.path + '.');
    } catch (error) {
      notify(error.message, 'error');
      if (error.status === 409) await renderFiles(explorer.path, explorer.file.path);
    }
  }

  async function executeCliCommand(form) {
    const data = new FormData(form);
    const action = String(data.get('action') || '');
    const profile = String(data.get('profile') || 'standard');
    const timeoutSeconds = Math.min(1800, Math.max(1, Number(data.get('timeout')) || 120));
    const concurrency = Number(data.get('concurrency') || 1);
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) {
      notify('Parallel workers must be a whole number from 1 to 8.', 'error');
      return;
    }
    const tool = String(data.get('tool') || '').trim();
    if (action === 'engine-run' && !window.confirm(
      'Run the selected FORGE checks in this workspace? Project test/build commands may execute.'
    )) return;
    const button = form.querySelector('button[type="submit"]');
    const target = $('#cli-command-output');
    if (button) { button.disabled = true; button.textContent = 'EXECUTING…'; }
    if (target) { target.hidden = false; target.textContent = 'Starting local FORGE CLI…'; }
    try {
      const result = await api('/api/cli/execute', {
        method: 'POST',
        body: {
          action,
          profile,
          timeoutSeconds,
          concurrency,
          ...(action === 'policy-evaluate' ? { tool } : {}),
          ...(action === 'engine-run' ? { confirmed: true } : {}),
        },
      });
      const sections = [
        'forge ' + action,
        'Exit code: ' + result.exitCode,
        result.stdout || '',
        result.stderr ? '\\n[stderr]\\n' + result.stderr : '',
        result.outputTruncated ? '\\n[output truncated at the safety limit]' : '',
      ].filter(Boolean);
      if (target) target.textContent = sections.join('\\n');
      notify(result.status === 'passed' ? 'FORGE command completed.' : 'FORGE command exited with code ' + result.exitCode,
        result.status === 'passed' ? 'success' : 'error');
      if (action === 'engine-run') {
        await refresh();
      }
    } catch (error) {
      if (target) target.textContent = error.message;
      notify(error.message, 'error');
    } finally {
      if (button) { button.disabled = false; button.textContent = 'RUN FORGE COMMAND ↗'; }
    }
  }

  function renderCli() {
    const commands = [
      ['Start Control Center', 'forge gui'],
      ['Inspect environment', 'forge doctor --json'],
      ['Inspect workspace', 'forge inspect . --deep'],
      ['Infer the engine plan', 'forge engine plan . --profile standard'],
      ['Run the engine', 'forge engine run . --profile standard'],
      ['Read a trace', 'forge engine trace TRACE_ID'],
      ['Evaluate a trace', 'forge engine evaluate TRACE_ID'],
      ['Review deployment gates', 'forge engine deploy . --dry-run'],
      ['Browse safe workspace files', 'forge files list'],
      ['Read a project text file', 'forge files read README.md'],
      ['Preview a proposed edit', 'forge files preview README.md --content-file ./proposed-README.md --json'],
      ['Save a reviewed edit', 'forge files write README.md --content-file ./proposed-README.md --expected-sha SHA256_FROM_READ --apply'],
      ['List encrypted credentials', 'forge credentials list'],
      ['Add an encrypted credential', 'forge credentials add "Deployment token" --username release-bot'],
      ['Reveal one credential', 'forge credentials reveal CREDENTIAL_ID'],
      ['Delete one credential', 'forge credentials delete CREDENTIAL_ID'],
      ['List execution evidence', 'forge trace list --format table'],
      ['Inspect verification adapters', 'forge backends . --profile standard'],
      ['Draft a reviewed plan with local AI', 'forge ai plan --model qwen2.5-coder:7b --goal "Run focused tests" --profile quick'],
      ['Evaluate a guardrail', 'forge guard check --tool filesystem.read'],
      ['Link the local command', 'npm run link:cli'],
    ];
    const actions = [
      ['doctor', 'Runtime diagnostics'],
      ['inspect', 'Workspace inspection'],
      ['backends', 'Detected verification adapters'],
      ['engine-plan', 'Infer execution plan'],
      ['engine-run', 'Run execution engine (confirmation required)'],
      ['engine-deploy', 'Deployment preflight (no publishing)'],
      ['trace-list', 'List recent traces'],
      ['policy-show', 'Show guardrail policy'],
      ['policy-evaluate', 'Evaluate a tool policy'],
    ];
    pageContent.innerHTML = pageHeader('09 / TERMINAL', 'CLI commands', 'Run a curated set of native FORGE CLI operations against the selected workspace. No browser-supplied shell text is executed.')
      + panel('Live FORGE command runner', 'LOCAL EXECUTION', '<form id="cli-command-form" class="settings-form"><label>COMMAND<select name="action">' + actions.map(([id,label]) => '<option value="' + id + '">' + escapeHtml(label) + '</option>').join('') + '</select></label><div class="form-grid"><label>PROFILE<select name="profile"><option value="quick">Quick</option><option value="standard" selected>Standard</option><option value="release">Release</option></select></label><label>TIMEOUT (SECONDS)<input name="timeout" type="number" min="1" max="1800" value="120"></label><label>PARALLEL WORKERS<input name="concurrency" type="number" min="1" max="8" value="1"></label></div><label>TOOL IDENTIFIER <input name="tool" maxlength="128" placeholder="filesystem.read (policy evaluation only)"></label><p class="panel-copy">Only the operations listed here can run. Execution uses argv directly with no shell; project checks require a second confirmation before starting.</p><button type="submit" class="button button-primary">RUN FORGE COMMAND ↗</button></form><pre id="cli-command-output" class="cli-run-output" hidden aria-live="polite"></pre>')
      + '<section class="panel"><div class="eyebrow">FORGE COMMAND REFERENCE</div><h2>Run from your project root</h2><div class="cli-list">' + commands.map(([label, command]) => '<div class="cli-row"><div><strong>' + escapeHtml(label) + '</strong>' + commandBox(command) + '</div></div>').join('') + '</div></section>'
      + panel('Advanced interactive terminal', 'YOUR TERMINAL', '<p class="panel-copy">Use your system terminal for advanced flags and custom shell composition. The browser runner intentionally does not accept arbitrary commands or shell expressions.</p><code class="path-code">cd ' + escapeHtml(state.settings.workspacePath) + '</code>');
  }

  function renderPython() {
    pageContent.innerHTML = pageHeader('10 / DEVELOPER SDK', 'Python SDK', 'Use the local Control Center and execution engine from Python applications with the standard-library client.')
      + '<section class="content-grid"><div class="stack">'
      + panel('Install from this checkout', 'PYTHON PACKAGE', commandBox('python -m pip install -e ./python') + '<p class="panel-copy">No requests dependency is required. The SDK uses Python standard-library HTTP and cookie handling.</p>')
      + panel('Connect and run', 'PYTHON EXAMPLE', '<pre class="code-sample">from forge_sdk import ForgeClient\n\nclient = ForgeClient()\nclient.login("forge-owner", "your-password")\n\nplan = client.plan(profile="standard")\nprint(plan["checks"])\n\nrun = client.run_verification(profile="standard")\nprint(run["traceId"])\n\ntrace = client.trace(run["traceId"])\nprint(trace["evaluation"])\nclient.logout()</pre><button class="button button-secondary button-small" data-action="copy" data-copy="from forge_sdk import ForgeClient\n\nclient = ForgeClient()\nclient.login(&quot;forge-owner&quot;, &quot;your-password&quot;)\nplan = client.plan(profile=&quot;standard&quot;)\nrun = client.run_verification(profile=&quot;standard&quot;)\nprint(client.trace(run[&quot;traceId&quot;]))">COPY EXAMPLE</button>')
      + '</div><div class="stack">' + panel('SDK capabilities', 'LOCAL HTTP API', '<div class="feature-list">' + ['First-boot account setup and login','Cookie-backed local session','Plan inference and verification execution','Project-script execution with explicit confirmation','Workspace file listing and text reading','Diff preview and SHA-256 guarded file saves','Encrypted credential vault with owner re-authentication','Vault add, reveal and delete operations','Trace listing, inspection and regression comparison','Deployment preflight and local release-candidate build/verification','Owner profile and password rotation','Settings and time-based appearance preferences','Local allow/deny policy evaluation and rule management','Local Ollama assistant, reviewed plan drafting and context-aware recommendations'].map((item) => '<div class="feature-row"><span>✓</span>' + escapeHtml(item) + '</div>').join('') + '</div>')
      + panel('Security model', 'PYTHON CLIENT', '<p class="panel-copy">The SDK accepts a loopback Control Center URL only. Do not put passwords into source files. Read credentials from a prompt or a secure secret manager, and call <code>logout()</code> when finished.</p>') + '</div></section>';
  }

  async function renderAssistant() {
    const result = await api('/api/ai/status');
    state.ai = result;
    const modelOptions = result.models.map((model) => '<option value="' + escapeHtml(model.name) + '">' + escapeHtml(model.name) + '</option>').join('');
    const online = result.status === 'online';
    const modelSelect = '<select name="model" required>' + modelOptions + '</select>';
    pageContent.innerHTML = pageHeader('11 / LOCAL INTELLIGENCE', 'Inference & assistant',
      'Ask a local model, inspect verification failures and draft safe plans using FORGE-discovered checks. Model requests stay on this machine.')
      + '<section class="content-grid"><div class="stack">'
      + panel('Local inference provider', 'OLLAMA / LOOPBACK',
        '<div class="provider-card"><div class="provider-icon">✳</div><div><strong>Ollama</strong><small>http://127.0.0.1:11434</small></div>' + badge(result.status, result.status.toUpperCase()) + '</div>'
        + '<p class="panel-copy">' + escapeHtml(online ? result.models.length + ' local model(s) discovered. Inference uses bounded timeouts and response limits.' : 'Ollama is not running or did not respond. Start Ollama locally and pull a model to enable the assistant.') + '</p>'
        + (online ? '<form id="ai-form" class="settings-form"><label>LOCAL MODEL' + modelSelect + '</label><label>INFERENCE PROMPT<textarea name="prompt" rows="5" maxlength="8000" placeholder="Ask a question, inspect a failure or reason about a design…" required></textarea></label><button type="submit" class="button button-primary">RUN LOCAL INFERENCE ↗</button></form>' : commandBox('ollama serve') + commandBox('ollama pull qwen2.5-coder:7b'))
        + '<div id="ai-response" class="ai-response" hidden></div>')
      + '</div><div class="stack">'
      + (online ? panel('Draft a verification plan', 'AI-ASSISTED · HUMAN REVIEW',
        '<form id="ai-plan-form" class="settings-form"><label>LOCAL MODEL' + modelSelect + '</label><label>VERIFICATION PROFILE<select name="profile"><option value="quick">Quick</option><option value="standard" selected>Standard</option><option value="release">Release</option></select></label><label>WHAT SHOULD FORGE VERIFY?<textarea name="goal" rows="5" maxlength="4000" placeholder="For example: focus on Python correctness, run the fast tests and check formatting…" required></textarea></label><p class="panel-copy">Only FORGE-discovered check names and adapter types are sent to the local model. Model output cannot add commands or execute actions.</p><button type="submit" class="button button-primary">DRAFT REVIEW PLAN ↗</button></form><div id="ai-plan-response" class="ai-response" hidden></div>')
        : '')
      + panel('Model evaluation workspace', 'BENCHMARK / QUALITY GATE',
        '<p class="panel-copy">Run repeatable test datasets against local models, compare response correctness and review latency percentiles.</p><a class="button button-secondary button-small" href="/evaluation" data-route="/evaluation">OPEN MODEL EVALUATION ↗</a>')
      + panel('Suggested requests', 'ASSISTANT PROMPTS',
        '<div class="suggestion-list">' + [
          'Explain why the latest verification failed.',
          'Suggest focused tests for the current project.',
          'Review the release readiness gates.',
          'Explain this execution trace and its quality score.',
        ].map((suggestion) => '<button type="button" class="suggestion-button" data-action="use-prompt" data-prompt="' + escapeHtml(suggestion) + '">' + escapeHtml(suggestion) + ' ↗</button>').join('') + '</div>')
      + panel('Human approval always required', 'NO SILENT EXECUTION',
        '<p class="panel-copy">Assistant responses are advisory. FORGE does not execute model-generated commands, apply generated edits or promote releases. Review a draft in the Planner and explicitly start verification yourself.</p>')
      + '</div></section>';
  }

  async function renderModelEvaluation() {
    const result = await api('/api/ai/status');
    state.ai = result;
    const online = result.status === 'online';
    const modelOptions = result.models.map((model) => '<option value="' + escapeHtml(model.name) + '">' + escapeHtml(model.name) + '</option>').join('');
    const sampleCases = escapeHtml(JSON.stringify([
      { id: 'instruction-following', prompt: 'Reply with exactly this text and nothing else: FORGE_READY', expected: 'FORGE_READY', match: 'exact' },
      { id: 'structured-output', prompt: 'Return only this JSON object with no markdown: {"ok":true}', expected: '{"ok":true}', match: 'exact' },
      { id: 'short-answer', prompt: 'Reply with only the number 42.', expected: '42', match: 'exact' },
    ], null, 2));
    pageContent.innerHTML = pageHeader('12 / QUALITY ENGINEERING', 'Model evaluation lab',
      'Run a reproducible local benchmark, measure response latency and apply a transparent quality threshold.',
      '<a href="/assistant" class="button button-secondary" data-route="/assistant">OPEN INFERENCE WORKSPACE ↗</a>')
      + '<section class="metric-grid compact">'
      + '<article class="metric-card">' + iconBox('✳', 'teal') + '<div><small>PROVIDER</small><strong>' + (online ? 'OLLAMA' : 'OFFLINE') + '</strong></div></article>'
      + '<article class="metric-card">' + iconBox('▤', 'green') + '<div><small>MAX TEST CASES</small><strong>50</strong></div></article>'
      + '<article class="metric-card">' + iconBox('◷', 'amber') + '<div><small>MAX WORKERS</small><strong>4</strong></div></article>'
      + '<article class="metric-card">' + iconBox('◈', 'blue') + '<div><small>RESULT RETENTION</small><strong>SESSION ONLY</strong></div></article>'
      + '</section>'
      + '<section class="content-grid"><div class="stack">'
      + panel('Benchmark suite', 'RUN / MEASURE / REVIEW',
        online ? '<form id="ai-evaluation-form" class="settings-form">'
          + '<label>LOCAL MODEL<select name="model" required>' + modelOptions + '</select></label>'
          + '<div class="form-grid"><label>MINIMUM SCORE<select name="minimumScore"><option value="100" selected>100% · strict</option><option value="90">90%</option><option value="80">80%</option><option value="70">70%</option></select></label>'
          + '<label>PARALLEL REQUESTS<select name="concurrency"><option value="1" selected>1 · sequential</option><option value="2">2 workers</option><option value="4">4 workers</option></select></label></div>'
          + '<label>TEST CASES · JSON<textarea name="cases" rows="14" maxlength="64000" spellcheck="false" required>' + sampleCases + '</textarea></label>'
          + '<p class="panel-copy">Each case defines a unique id, prompt and expected response. Match modes: exact, contains or starts-with. Matching is case-insensitive unless caseSensitive is true.</p>'
          + '<button type="submit" class="button button-primary">RUN MODEL EVALUATION ↗</button></form>'
          : '<div class="provider-card"><div class="provider-icon">✳</div><div><strong>Ollama unavailable</strong><small>127.0.0.1:11434</small></div>' + badge('offline', 'OFFLINE') + '</div><p class="panel-copy">Start Ollama and install at least one local model to unlock the benchmark runner.</p>' + commandBox('ollama serve') + commandBox('ollama pull qwen2.5-coder:7b')
      + '<div id="ai-evaluation-response" class="ai-response"' + (state.aiEvaluation ? '' : ' hidden') + '>'
      + (state.aiEvaluation ? modelEvaluationMarkup(state.aiEvaluation) : '') + '</div>')
      + '</div><div class="stack">'
      + panel('Scoring contract', 'DETERMINISTIC MATCHING',
        '<div class="readiness-list"><div class="readiness-row"><span class="readiness-mark ok">1</span><div><strong>Case validation</strong><small>1–50 cases, unique IDs and bounded prompt/expected lengths</small></div></div><div class="readiness-row"><span class="readiness-mark ok">2</span><div><strong>Response comparison</strong><small>Exact, contains or starts-with matching with optional case sensitivity</small></div></div><div class="readiness-row"><span class="readiness-mark ok">3</span><div><strong>Quality threshold</strong><small>Pass percentage compared with the selected minimum score</small></div></div><div class="readiness-row"><span class="readiness-mark ok">4</span><div><strong>Latency profile</strong><small>Average, P50 and P95 response duration plus provider token telemetry</small></div></div></div>')
      + panel('Resource and privacy limits', 'LOCAL / BOUNDED',
        '<p class="panel-copy">The runner supports up to four concurrent requests. Each inference has a bounded timeout and response size. Test inputs and model responses remain in this browser session and are not added to FORGE execution traces or written to disk.</p>')
      + panel('Interpret the score carefully', 'EVALUATION ≠ CERTIFICATION',
        '<p class="panel-copy">A score measures only the cases and matching rules in your dataset. It is not a general measure of model intelligence, factuality or safety. Use representative tests and review results before treating a threshold as a release signal.</p>')
      + '</div></section>';
  }

  async function draftLocalAiPlan(form) {
    const data = new FormData(form);
    const button = form.querySelector('button[type="submit"]');
    const target = $('#ai-plan-response');
    if (button) { button.disabled = true; button.textContent = 'DRAFTING LOCALLY…'; }
    if (target) { target.hidden = false; target.textContent = 'Asking local Ollama to select from FORGE-discovered checks…'; }
    try {
      const result = await api('/api/ai/plan-draft', {
        method: 'POST',
        body: { model: data.get('model'), profile: data.get('profile'), goal: data.get('goal') },
      });
      const draft = result.draft;
      state.aiPlanDraft = draft;
      const checks = draft.selectedChecks.map((check) =>
        '<div class="readiness-row"><span class="readiness-mark ok">✓</span><div><strong>' + escapeHtml(check.name) + '</strong><small>' + escapeHtml(check.adapter + ' · ' + [check.command, ...check.args].join(' ')) + '</small></div></div>'
      ).join('');
      const risks = draft.riskNotes.map((note) =>
        '<div class="readiness-row"><span class="readiness-mark pending">!</span><div><strong>RISK NOTE</strong><small>' + escapeHtml(note) + '</small></div></div>'
      ).join('');
      if (target) target.innerHTML = '<div class="eyebrow">LOCAL DRAFT · ' + escapeHtml(draft.model) + '</div><p class="panel-copy">' + escapeHtml(draft.rationale) + '</p><div class="readiness-list">' + checks + risks + '</div><p class="panel-copy">Nothing has executed. This draft selected ' + draft.selectedChecks.length + ' check(s) from the trusted catalog.</p><button type="button" class="button button-primary" data-action="review-ai-plan">REVIEW SELECTED CHECKS IN PLANNER ↗</button>';
      notify('Local plan draft is ready for review.');
    } catch (error) {
      if (target) target.textContent = error.message;
      notify(error.message, 'error');
    } finally {
      if (button) { button.disabled = false; button.textContent = 'DRAFT REVIEW PLAN ↗'; }
    }
  }

  async function askLocalAi(model, prompt) {
    const button = $('#ai-form button[type="submit"]');
    if (button) { button.disabled = true; button.textContent = 'ASKING LOCAL MODEL…'; }
    const target = $('#ai-response');
    if (target) { target.hidden = false; target.textContent = 'Generating locally…'; }
    try {
      const result = await api('/api/ai/explain', { method: 'POST', body: { model, prompt } });
      const metrics = result.metrics || {};
      if (target) target.innerHTML = '<div class="eyebrow">LOCAL MODEL RESPONSE · ' + escapeHtml(result.model) + '</div><pre class="ai-output">' + escapeHtml(result.response) + '</pre><small>Generated locally · '
        + (metrics.durationMs === undefined ? 'timing unavailable' : escapeHtml(metrics.durationMs + ' ms'))
        + ' · ' + (metrics.generatedTokens === null || metrics.generatedTokens === undefined ? 'token count unavailable' : escapeHtml(metrics.generatedTokens + ' generated tokens'))
        + ' · ' + (metrics.tokensPerSecond === null || metrics.tokensPerSecond === undefined ? 'throughput unavailable' : escapeHtml(metrics.tokensPerSecond + ' tokens/s'))
        + ' · no hosted AI provider was contacted.</small>';
    } catch (error) {
      if (target) target.textContent = error.message;
      notify(error.message, 'error');
    } finally {
      if (button) { button.disabled = false; button.textContent = 'ASK LOCAL MODEL ↗'; }
    }
  }

  async function useSuggestedPrompt(prompt) {
    let fullPrompt = prompt;
    try {
      if (/latest failure|trace/i.test(prompt)) {
        const runs = await api('/api/verification-runs');
        const latest = (runs.runs || [])[0];
        if (latest) {
          fullPrompt += '\n\nLatest FORGE execution summary (metadata only; no source files or environment variables):\n'
            + JSON.stringify({
              status: latest.status,
              profile: latest.profile,
              checks: latest.checks.map(({ name, status, error, errorCode, exitCode }) => ({
                name, status, error, errorCode, exitCode,
              })),
              evaluation: latest.evaluation,
            }, null, 2);
        }
      }
    } catch { /* Keep the user's selected question if no recent run can be read. */ }
    const form = $('#ai-form');
    if (form) {
      form.elements.prompt.value = fullPrompt;
      form.elements.prompt.focus();
    } else {
      notify('Start Ollama locally to use the assistant.', 'error');
    }
  }

  function modelEvaluationMarkup(result) {
    const rows = result.cases.map((item) => {
      const detail = item.error || item.response || item.status;
      return '<div class="run-check"><span class="check-state ' + escapeHtml(item.status) + '">'
        + (item.status === 'passed' ? '✓' : item.status === 'failed' || item.status === 'error' ? '×' : '·')
        + '</span><div><strong>' + escapeHtml(item.id) + '</strong><small>'
        + escapeHtml(String(detail).slice(0, 240)) + '</small></div>'
        + badge(item.status, item.status.toUpperCase()) + '</div>';
    }).join('');
    const latency = result.latency || {};
    return '<div class="score-view"><strong>' + result.score + '<small>/100</small></strong><div>'
      + badge(result.verdict, result.verdict.toUpperCase())
      + '<p>' + result.counts.passed + ' passed · ' + result.counts.failed + ' failed · '
      + result.counts.errors + ' errors · ' + result.counts.cancelled + ' cancelled</p>'
      + '<small>' + (result.qualityGate ? 'Quality threshold satisfied.' : 'Quality threshold not satisfied.')
      + ' Minimum: ' + result.minimumScore + '% · Average latency: '
      + (latency.averageMs === null ? '—' : latency.averageMs + ' ms')
      + ' · P50: ' + (latency.p50Ms === null ? '—' : latency.p50Ms + ' ms')
      + ' · P95: ' + (latency.p95Ms === null ? '—' : latency.p95Ms + ' ms') + '</small></div></div>'
      + '<div class="row-list">' + rows + '</div>'
      + '<p class="panel-copy">Local-only evaluation · ' + escapeHtml(result.model)
      + ' · ' + result.durationMs + ' ms · results remain in this browser session only.</p>';
  }

  async function runAiEvaluation(form) {
    const data = new FormData(form);
    const button = form.querySelector('button[type="submit"]');
    const target = $('#ai-evaluation-response');
    let cases;
    try {
      cases = JSON.parse(String(data.get('cases') || ''));
    } catch {
      notify('Evaluation cases must be valid JSON.', 'error');
      return;
    }
    if (button) { button.disabled = true; button.textContent = 'RUNNING BENCHMARK…'; }
    if (target) {
      target.hidden = false;
      target.textContent = 'Running bounded local evaluation cases. Results will appear when the benchmark completes…';
    }
    try {
      const result = await api('/api/ai/evaluate', {
        method: 'POST',
        body: {
          model: data.get('model'),
          cases,
          minimumScore: Number(data.get('minimumScore')),
          concurrency: Number(data.get('concurrency')),
        },
      });
      state.aiEvaluation = result;
      if (target) target.innerHTML = modelEvaluationMarkup(result);
      notify('Model evaluation completed: ' + result.score + '/100.',
        result.qualityGate ? 'success' : 'error');
    } catch (error) {
      if (target) target.textContent = error.message || 'Model evaluation failed.';
      notify(error.message || 'Model evaluation failed.', 'error');
    } finally {
      if (button) { button.disabled = false; button.textContent = 'RUN MODEL EVALUATION ↗'; }
    }
  }

  async function renderInstallations() {
    const plan = await api('/api/deployment/plan');
    const apt = plan.checks.find((check) => check.id === 'apt-key');
    pageContent.innerHTML = pageHeader('12 / DISTRIBUTION', 'Installations', 'Install FORGE locally, use a pinned development checkout or deploy the signed APT archive when its protected release gates are active.')
      + '<section class="panel installation-status-panel"><div class="installation-status-icon">↓</div><div><div class="eyebrow">SIGNED APT REPOSITORY</div><h2>' + (apt?.status === 'ready' ? 'Archive key pins published' : 'Repository not yet active') + '</h2><p>' + escapeHtml(apt?.detail || 'APT publication is pending.') + '</p></div>' + badge(apt?.status || 'pending', String(apt?.status || 'pending').toUpperCase()) + '</section>'
      + '<section class="install-grid">' + installCard('LINUX / macOS', 'Interactive shell installer', 'Choose stable, beta, nightly, development or an exact ref. Inspect the downloaded script first.', 'curl -fsSL https://raw.githubusercontent.com/NetCore-Technologies/FORGE/latest/development/installers/install.sh -o forge-install.sh && less forge-install.sh && bash forge-install.sh')
      + installCard('WINDOWS / POWERSHELL', 'Interactive PowerShell installer', 'Choose your channel and install under your user profile. No administrator access is needed for the user-scoped install.', 'Invoke-WebRequest -Uri \'https://raw.githubusercontent.com/NetCore-Technologies/FORGE/latest/development/installers/install.ps1\' -OutFile .\\forge-install.ps1')
      + installCard('DEBIAN / UBUNTU', 'Signed APT package', 'The bootstrapper refuses inactive metadata and verifies both the archive key fingerprint and SHA-256 before configuring APT.', 'curl -fsSL https://raw.githubusercontent.com/NetCore-Technologies/FORGE/latest/development/installers/apt.sh -o forge-apt.sh && less forge-apt.sh && bash forge-apt.sh')
      + installCard('FROM SOURCE', 'Start the local Control Center', 'Run the multi-page application from the FORGE checkout. The dev server uses the local Node API and engine.', 'npm install && npm run dev')
      + '</section><section class="panel"><div class="eyebrow">SOFTWARE LIFECYCLE</div><h2>Manage installed updates</h2><p class="panel-copy">The Update Center detects whether this copy came from APT, the FORGE installer, npm or a source checkout.</p><a class="button button-secondary" href="/updates" data-route="/updates">OPEN UPDATE CENTER ↗</a></section><section class="panel apt-details"><div class="eyebrow">APT ACTIVATION GATE</div><h2>The repository must be genuinely signed.</h2><p class="panel-copy">Public APT activation requires the protected FORGE_APT_SIGNING_PRIVATE_KEY and FORGE_APT_SIGNING_PASSPHRASE secrets, the matching key ID and fingerprint variables, an approved release and a successful GitHub Pages deployment. The installer stays fail-closed until <code>key-info.json</code> is published as active.</p><div class="apt-command">' + commandBox('sudo apt update && sudo apt install forge') + '</div><p class="muted">The command above becomes usable after the signed archive is deployed. It is not an active installation route yet.</p></section>';
  }

  async function renderUpdates() {
    const status = await api('/api/update/status');
    state.updateStatus = status;
    const installation = status.installation || {};
    const sourceLabels = {
      apt: 'Debian / APT package',
      installer: 'FORGE channel installer · global npm prefix',
      npm: 'npm registry package',
      source: 'Git source checkout',
      unknown: 'Unrecognised installation',
    };
    const source = sourceLabels[installation.source] || 'Unrecognised installation';
    const target = status.target ? (status.target.version || status.target.ref || 'Available') : 'No newer version';
    const methodCopy = installation.source === 'apt'
      ? 'Updates are installed through the configured APT repository.'
      : installation.source === 'installer'
        ? 'Updates are staged from the same official GitHub channel/ref and installed into the recorded global npm prefix.'
        : installation.source === 'npm'
          ? 'Updates are installed through the npm registry and global package manager.'
          : installation.source === 'source'
            ? 'Only a clean checkout with the official FORGE remote can be fast-forwarded.'
            : 'This installation source is not managed by FORGE.';
    pageContent.innerHTML = pageHeader('13 / SOFTWARE LIFECYCLE', 'Software updates',
      'FORGE checks the channel and package source this installation actually uses. Updates are never applied without your confirmation.',
      '<button type="button" class="button button-secondary" data-action="check-updates">CHECK AGAIN ↻</button>')
      + '<section class="metric-grid compact">'
      + '<article class="metric-card">' + iconBox('◈', 'teal') + '<div><small>INSTALLED VERSION</small><strong>' + escapeHtml(status.currentVersion || 'UNKNOWN') + '</strong></div></article>'
      + '<article class="metric-card">' + iconBox('↓', 'blue') + '<div><small>INSTALLATION SOURCE</small><strong>' + escapeHtml(installation.source || 'UNKNOWN').toUpperCase() + '</strong></div></article>'
      + '<article class="metric-card">' + iconBox('↻', 'green') + '<div><small>UPDATE CHANNEL</small><strong>' + escapeHtml(installation.channel || 'UNKNOWN').toUpperCase() + '</strong></div></article>'
      + '<article class="metric-card">' + iconBox('◎', 'amber') + '<div><small>AVAILABLE TARGET</small><strong>' + escapeHtml(target) + '</strong></div></article>'
      + '</section><section class="content-grid"><div class="stack">'
      + panel('Update status', 'AUTOMATIC SOURCE DETECTION',
        '<div class="provider-card"><div class="provider-icon">↻</div><div><strong>' + escapeHtml(source) + '</strong><small>' + escapeHtml(installation.ref || 'No tracked ref') + '</small></div>'
        + badge(status.updateAvailable ? 'warning' : status.supported ? 'ready' : 'pending',
          status.updateAvailable ? 'UPDATE AVAILABLE' : status.supported ? 'UP TO DATE' : 'UNMANAGED') + '</div>'
        + '<p class="panel-copy">' + escapeHtml(status.message || 'No update status is available.') + '</p>'
        + '<p class="panel-copy">' + escapeHtml(methodCopy) + '</p>'
        + '<div class="form-actions"><button type="button" class="button button-primary" data-action="apply-update" ' + (!status.updateAvailable ? 'disabled' : '') + '>INSTALL UPDATE ↗</button>'
        + '<button type="button" class="button button-secondary" data-action="check-updates">CHECK AGAIN</button></div>')
      + panel('Safe update policy', 'PROTECTED REPLACEMENT',
        '<div class="feature-list">' + [
          'Preserves the installation channel and package source',
          'Rejects untrusted remotes and dirty source checkouts',
          'Requires explicit confirmation before replacing software',
          'Restarts are not automatic; review active runs before restarting',
        ].map((item) => '<div class="feature-row"><span>✓</span>' + escapeHtml(item) + '</div>').join('') + '</div>')
      + '</div><div class="stack">'
      + panel('Installation provenance', 'LOCAL INSTALL METADATA',
        '<div class="info-table"><div><small>INSTALL REF</small><strong>' + escapeHtml(installation.ref || 'Not recorded') + '</strong></div>'
        + '<div><small>PACKAGE PREFIX</small><strong>' + escapeHtml(installation.prefix || 'Managed by operating system') + '</strong></div>'
        + '<div><small>LAST CHECK</small><strong>' + escapeHtml(formatDate(status.checkedAt)) + '</strong></div></div>')
      + panel('Command line', 'NATIVE FORGE COMMAND',
        commandBox('forge update --check') + commandBox('forge update') + commandBox('forge update --yes --json'))
      + '</div></section>';
  }

  async function applyUpdateFromCenter() {
    const status = state.updateStatus;
    if (!status?.updateAvailable) throw new Error('There is no update ready to install.');
    const accepted = window.confirm(
      'Install the FORGE ' + (status.target?.version || status.target?.ref || 'available') + ' update?\\n\\n'
      + 'Source: ' + (status.installation?.source || 'unknown') + '\\n'
      + 'Channel: ' + (status.installation?.channel || 'unknown')
    );
    if (!accepted) return;
    const result = await api('/api/update/apply', { method: 'POST', body: { confirmed: true } });
    notify(result.result?.message || 'FORGE update completed.');
    await renderUpdates();
  }

  function installCard(group, title, description, command) {
    return '<article class="install-card"><div class="eyebrow">' + escapeHtml(group) + '</div><h3>' + escapeHtml(title) + '</h3><p>' + escapeHtml(description) + '</p>' + commandBox(command) + '</article>';
  }

  async function openWorkspaceBrowser(targetId) {
    const input = document.getElementById(targetId);
    if (!input) {
      notify('Workspace path field is no longer available.', 'error');
      return;
    }
    state.workspaceBrowseTarget = targetId;
    const selected = input.value.trim() || state.settings?.workspacePath || '';
    await browseWorkspaceDirectory(selected);
  }

  async function browseWorkspaceDirectory(selectedPath) {
    const query = selectedPath ? '?path=' + encodeURIComponent(selectedPath) : '';
    try {
      const result = await api('/api/workspace/browse' + query);
      const dialog = $('#dialog-root');
      const folders = result.directories || [];
      dialog.innerHTML = '<div class="modal-backdrop" data-action="browse-backdrop">'
        + '<section class="folder-modal" role="dialog" aria-modal="true" aria-labelledby="folder-title">'
        + '<header><div><div class="eyebrow">LOCAL FILE SYSTEM</div><h2 id="folder-title">Choose a workspace folder</h2></div>'
        + '<button type="button" class="icon-button" data-action="browse-cancel" aria-label="Close folder picker">×</button></header>'
        + '<div class="folder-current"><span>SELECTED DIRECTORY</span><code>' + escapeHtml(result.path) + '</code></div>'
        + '<div class="folder-toolbar">' + (result.parent
          ? '<button type="button" class="button button-secondary button-small" data-action="browse-up" data-path="' + escapeHtml(result.parent) + '">↑ UP ONE LEVEL</button>'
          : '<span class="muted">TOP LEVEL</span>') + '<span class="muted">' + folders.length + ' folder(s)</span></div>'
        + '<div class="folder-list">' + (folders.length
          ? folders.map((folder) => '<button type="button" class="folder-row" data-action="browse-folder" data-path="' + escapeHtml(folder.path) + '"><span class="folder-icon">▰</span><strong>' + escapeHtml(folder.name) + '</strong><span>OPEN ↗</span></button>').join('')
          : '<div class="empty-state"><span class="empty-symbol">◇</span><strong>No child folders</strong><p>This directory can still be selected as your workspace.</p></div>')
        + '</div><footer><button type="button" class="button button-quiet" data-action="browse-cancel">CANCEL</button>'
        + '<button type="button" class="button button-primary" data-action="browse-select" data-path="' + escapeHtml(result.path) + '">USE THIS FOLDER ↗</button></footer>'
        + '</section></div>';
      const close = $('[data-action="browse-cancel"]', dialog);
      close?.focus();
    } catch (error) {
      notify(error.message || 'Could not browse this directory.', 'error');
    }
  }

  function closeWorkspaceBrowser() {
    $('#dialog-root').replaceChildren();
    state.workspaceBrowseTarget = null;
  }

  function clearCredentialVaultMemory() {
    window.clearTimeout(state.vaultLockTimer);
    state.vaultLockTimer = null;
    state.vaultPassword = null;
    state.vaultEntries = [];
    state.vaultError = null;
    state.revealedCredential = null;
  }

  function scheduleCredentialVaultLock() {
    window.clearTimeout(state.vaultLockTimer);
    state.vaultLockTimer = window.setTimeout(() => {
      if (routeName() !== 'credentials' || !state.vaultPassword) return;
      clearCredentialVaultMemory();
      renderCredentials();
      notify('Credential vault auto-locked after five minutes.');
    }, 5 * 60 * 1000);
  }

  async function renderCredentials() {
    if (!state.vaultPassword) {
      pageContent.innerHTML = pageHeader('15 / ACCOUNT SECURITY', 'Credential vault', 'Store local API tokens and service credentials encrypted on disk. Unlock the vault with your owner password; secrets are never placed in project files or browser storage.')
        + '<section class="content-grid"><div class="stack"><form id="credential-unlock-form" class="panel settings-form"><div class="eyebrow">AES-256-GCM / SCRYPT</div><h2>Unlock your vault</h2><p class="panel-copy">Your vault is encrypted using a key derived from your local owner password. Re-enter it to access, add, reveal or delete credentials.</p><label>OWNER PASSWORD<input name="currentPassword" type="password" autocomplete="current-password" required></label>'
        + (state.vaultError ? '<div class="form-message" role="alert">' + escapeHtml(state.vaultError) + '</div>' : '')
        + '<button class="button button-primary" type="submit">UNLOCK CREDENTIAL VAULT ↗</button></form></div><div class="stack">'
        + panel('Encrypted storage', 'LOCAL ONLY', '<div class="feature-list"><div class="feature-row"><span>✓</span>AES-256-GCM authenticated encryption</div><div class="feature-row"><span>✓</span>Scrypt-derived key from your owner password</div><div class="feature-row"><span>✓</span>Only ciphertext is stored on disk</div><div class="feature-row"><span>✓</span>Password changes re-encrypt existing entries</div><div class="feature-row"><span>✓</span>Secrets are omitted from traces and activity</div></div>')
        + panel('Usage boundary', 'NO AUTOMATIC INTEGRATION', '<p class="panel-copy">The vault stores secrets for your local workflows. It does not send credentials to a server or automatically attach them to project scripts, requests or deployments. Reveal a secret only when you need to copy it into a specific integration.</p>') + '</div></section>';
      return;
    }
    const entries = state.vaultEntries || [];
    const revealed = state.revealedCredential;
    pageContent.innerHTML = pageHeader('15 / ACCOUNT SECURITY', 'Credential vault', 'Local encrypted credentials. Unlock state and revealed values live only in this page session; locking or leaving the page clears them.')
      + '<section class="credential-toolbar"><div><div class="eyebrow">ENCRYPTED LOCAL STORE</div><strong>' + entries.length + ' / 50 credentials</strong><small>Owner re-authentication required for every vault operation</small></div>'
      + '<button type="button" class="button button-danger button-small" data-action="lock-vault">LOCK VAULT</button></section>'
      + '<section class="content-grid"><div class="stack"><section class="panel"><header class="panel-heading"><div><div class="eyebrow">SAVED ENTRIES</div><h2>Your credentials</h2></div>' + badge('good', 'ENCRYPTED AT REST') + '</header>'
      + (entries.length ? '<div class="credential-list">' + entries.map((entry) => '<article class="credential-card"><div class="credential-card-main"><span class="credential-icon">⚿</span><div><strong>' + escapeHtml(entry.label) + '</strong><small>' + escapeHtml(entry.username || 'No username') + ' · ' + entry.secretLength + ' character secret</small>' + (entry.notes ? '<p>' + escapeHtml(entry.notes) + '</p>' : '') + '</div></div><div class="credential-card-actions"><button type="button" class="button button-secondary button-small" data-action="reveal-credential" data-id="' + escapeHtml(entry.id) + '">REVEAL</button><button type="button" class="button button-danger button-small" data-action="delete-credential" data-id="' + escapeHtml(entry.id) + '">DELETE</button></div></article>').join('') + '</div>' : emptyState('Vault is empty', 'Add a service token or local integration secret. The secret itself is encrypted before it is written to disk.'))
      + (revealed ? '<section class="revealed-credential"><header><div><div class="eyebrow">SECRET REVEALED</div><strong>' + escapeHtml(revealed.label) + '</strong></div><button type="button" class="button button-quiet button-small" data-action="hide-credential">HIDE</button></header>'
        + (revealed.username ? '<div class="revealed-username"><small>USERNAME</small><span>' + escapeHtml(revealed.username) + '</span></div>' : '')
        + '<div class="secret-value"><code>' + escapeHtml(revealed.secret) + '</code><button type="button" data-action="copy" data-copy="' + escapeHtml(revealed.secret) + '">COPY SECRET</button></div></section>' : '') + '</section>'
      + '</div><div class="stack"><form id="credential-form" class="panel settings-form"><div class="eyebrow">NEW ENCRYPTED ENTRY</div><h2>Add a credential</h2><label>LABEL<input name="label" maxlength="80" placeholder="GitHub token, registry key…" required></label><label>USERNAME / KEY ID<input name="username" maxlength="160" placeholder="Optional identifier"></label><label>SECRET<input name="secret" type="password" maxlength="4096" autocomplete="new-password" required></label><label>NOTES<textarea name="notes" rows="3" maxlength="500" placeholder="Optional purpose or rotation note"></textarea></label><button class="button button-primary" type="submit">ENCRYPT & SAVE CREDENTIAL ↗</button></form>'
      + panel('Vault protection', 'CURRENT OWNER SESSION', '<p class="panel-copy">The credential file uses a random salt and nonce for every save. The owner password is verified before each read or write. When the owner password changes, FORGE re-encrypts the entries with the new password-derived key.</p><p class="muted">FORGE will not display a secret unless you explicitly choose REVEAL. Lock the vault or navigate away to clear the active reveal.</p>') + '</div></section>';
  }

  async function unlockCredentialVault(event) {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Credential unlock form is unavailable.');
    const data = new FormData(form);
    const password = String(data.get('currentPassword') || '');
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    try {
      const result = await api('/api/credentials/list', {
        method: 'POST',
        body: { currentPassword: password },
      });
      state.vaultPassword = password;
      state.vaultEntries = result.credentials || [];
      state.vaultError = null;
      state.revealedCredential = null;
      scheduleCredentialVaultLock();
      renderCredentials();
      notify('Credential vault unlocked.');
    } catch (error) {
      state.vaultError = error.message;
      await renderCredentials();
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function refreshCredentialEntries() {
    const result = await api('/api/credentials/list', {
      method: 'POST',
      body: { currentPassword: state.vaultPassword },
    });
    state.vaultEntries = result.credentials || [];
    state.revealedCredential = null;
    renderCredentials();
  }

  async function createCredential(event) {
    event.preventDefault();
    if (!state.vaultPassword) {
      clearCredentialVaultMemory();
      renderCredentials();
      return;
    }
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Credential form is unavailable.');
    const data = new FormData(form);
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    try {
      const result = await api('/api/credentials', {
        method: 'POST',
        body: {
          currentPassword: state.vaultPassword,
          label: data.get('label'),
          username: data.get('username'),
          secret: data.get('secret'),
          notes: data.get('notes'),
        },
      });
      form.reset();
      notify('Credential encrypted and saved.');
      scheduleCredentialVaultLock();
      await refreshCredentialEntries();
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function revealCredential(id) {
    if (!state.vaultPassword) return;
    const result = await api('/api/credentials/reveal', {
      method: 'POST',
      body: { currentPassword: state.vaultPassword, id },
    });
    state.revealedCredential = result.credential;
    scheduleCredentialVaultLock();
    renderCredentials();
  }

  async function removeCredential(id) {
    const item = state.vaultEntries.find((entry) => entry.id === id);
    if (!item || !window.confirm('Permanently delete the encrypted credential "' + item.label + '"?')) return;
    await api('/api/credentials/delete', {
      method: 'POST',
      body: { currentPassword: state.vaultPassword, id },
    });
    notify('Credential deleted.');
    scheduleCredentialVaultLock();
    await refreshCredentialEntries();
  }

  async function renderSettings() {
    const [profile, settings, budget, environmentPolicy] = await Promise.all([
      api('/api/auth/me'), api('/api/settings'), api('/api/resource-budget'), api('/api/environment-policy'),
    ]);
    state.settings = settings.settings;
    state.resourceBudget = budget.resourceBudget;
    applyTheme();
    const item = settings.settings;
    pageContent.innerHTML = pageHeader('13 / PREFERENCES', 'Settings & account', 'Manage your local owner profile, workspace folder, appearance and session security.')
      + '<section class="content-grid"><div class="stack">'
      + '<form id="settings-form" class="panel settings-form"><div class="eyebrow">WORKSPACE PREFERENCES</div><h2>Control Center settings</h2><label>PROJECT / WORKSPACE FOLDER<span class="path-picker"><input id="settings-workspace" name="workspacePath" value="' + escapeHtml(item.workspacePath) + '" maxlength="1024" required><button type="button" class="button button-secondary" data-action="browse-workspace">BROWSE…</button></span></label><div class="form-grid"><label>APPEARANCE<select name="theme"><option value="auto" ' + (item.theme === 'auto' ? 'selected' : '') + '>Automatic morning / afternoon / evening</option><option value="morning" ' + (item.theme === 'morning' ? 'selected' : '') + '>Morning</option><option value="afternoon" ' + (item.theme === 'afternoon' ? 'selected' : '') + '>Afternoon</option><option value="evening" ' + (item.theme === 'evening' ? 'selected' : '') + '>Evening</option></select></label><label>IDLE SESSION TIMEOUT<select name="sessionTimeoutMinutes">' + [15, 30, 60, 120, 240, 720].map((value) => '<option value="' + value + '" ' + (item.sessionTimeoutMinutes === value ? 'selected' : '') + '>' + value + ' minutes</option>').join('') + '</select></label><label>MORNING START<input name="morningStart" type="time" value="' + escapeHtml(item.morningStart) + '"></label><label>AFTERNOON START<input name="afternoonStart" type="time" value="' + escapeHtml(item.afternoonStart || '13:00') + '"></label><label>EVENING START<input name="eveningStart" type="time" value="' + escapeHtml(item.eveningStart) + '"></label></div><button class="button button-primary" type="submit">SAVE SETTINGS ↗</button><p class="muted">Workspace changes take effect immediately and are restored when the Control Center restarts. If the selected folder is moved or removed, FORGE falls back to the launch directory.</p></form>'
      + '<form id="resource-budget-form" class="panel settings-form"><div class="eyebrow">PROJECT SAFETY LIMITS</div><h2>Execution resource budget</h2><p class="panel-copy">Caps apply to every execution launched for this workspace. Lower the limits to protect laptops and shared runners; the CLI, GUI and engine all enforce the same values. Run `forge init` once in a new workspace before saving project-level limits; existing configuration is preserved.</p><div class="form-grid"><label>MAX PARALLEL CHECKS<input name="maxConcurrency" type="number" min="1" max="8" value="' + state.resourceBudget.maxConcurrency + '" required></label><label>MAX CHECK TIMEOUT (SECONDS)<input name="maxCheckTimeoutSeconds" type="number" min="1" max="1800" value="' + state.resourceBudget.maxCheckTimeoutSeconds + '" required></label><label>MAX CAPTURED OUTPUT (BYTES)<input name="maxOutputBytes" type="number" min="1024" max="16777216" step="1024" value="' + state.resourceBudget.maxOutputBytes + '" required></label><label>MAX CHECKS PER RUN<input name="maxChecksPerRun" type="number" min="1" max="500" value="' + state.resourceBudget.maxChecksPerRun + '" required></label></div><button class="button button-secondary" type="submit">SAVE RESOURCE BUDGET ↗</button><p class="muted">Current caps: ' + state.resourceBudget.maxConcurrency + ' workers, ' + state.resourceBudget.maxCheckTimeoutSeconds + ' seconds per check, ' + state.resourceBudget.maxOutputBytes.toLocaleString() + ' bytes of captured output, ' + state.resourceBudget.maxChecksPerRun + ' checks per run.</p></form>'
      + '<form id="environment-policy-form" class="panel settings-form"><div class="eyebrow">PROCESS ENVIRONMENT</div><h2>Environment variable allowlist</h2><p class="panel-copy">Verification commands receive a small OS/tooling baseline only. Add variable names this workspace needs, such as API_BASE_URL or DEPLOY_REGION. Values are read from the FORGE process at run time and are never saved in project configuration or traces. Explicitly allowlisted secrets will be visible to child processes.</p><label>ADDITIONAL VARIABLES<textarea name="allowlist" rows="5" maxlength="8192" placeholder="DEPLOY_REGION, API_BASE_URL">' + escapeHtml(environmentPolicy.allowlist.join(', ')) + '</textarea></label><small class="muted">Baseline inherited: ' + escapeHtml(environmentPolicy.baseline.join(', ')) + '. Dynamic-loader and shell startup variables are never inherited.</small><button class="button button-secondary" type="submit">SAVE ENVIRONMENT POLICY ↗</button></form>'
      + '</div><div class="stack">'
      + '<form id="profile-form" class="panel settings-form"><div class="eyebrow">SIGNED-IN PROFILE</div><h2>Local owner account</h2><div class="account-card"><span class="account-avatar">' + escapeHtml((profile.user.displayName || 'F').slice(0, 1).toUpperCase()) + '</span><div><strong>' + escapeHtml(profile.user.displayName) + '</strong><small>@' + escapeHtml(profile.user.username) + ' · OWNER</small></div></div><label>DISPLAY NAME<input name="displayName" value="' + escapeHtml(profile.user.displayName) + '" maxlength="80" required></label><button class="button button-secondary" type="submit">SAVE PROFILE</button><div class="info-table"><div><small>ACCOUNT CREATED</small><strong>' + escapeHtml(formatDate(profile.user.createdAt)) + '</strong></div><div><small>SESSION STARTED</small><strong>' + escapeHtml(formatDate(profile.user.sessionStartedAt)) + '</strong></div></div></form>'
      + '<form id="password-form" class="panel settings-form"><div class="eyebrow">ACCOUNT SECURITY</div><h2>Change password</h2><label>CURRENT PASSWORD<input name="currentPassword" type="password" autocomplete="current-password" required></label><label>NEW PASSWORD<input name="newPassword" type="password" minlength="12" maxlength="256" autocomplete="new-password" required></label><label>CONFIRM NEW PASSWORD<input name="confirmPassword" type="password" minlength="12" maxlength="256" autocomplete="new-password" required></label><button class="button button-secondary" type="submit">UPDATE PASSWORD</button><small class="muted">Changing the password revokes all current local sessions. Sign in again with the new password.</small></form>'
      + panel('Session controls', 'LOCAL AUTHENTICATION', '<p class="panel-copy">The browser session uses an HttpOnly, SameSite cookie. Sessions expire after the configured idle interval and are invalidated when the server restarts.</p><button class="button button-danger button-small" data-action="logout">SIGN OUT OF FORGE</button>') + '</div></section>';
  }

  async function saveEnvironmentPolicy(event) {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Environment policy form is unavailable.');
    const data = new FormData(form);
    const raw = String(data.get('allowlist') || '');
    const allowlist = raw.trim() ? raw.split(',').map((name) => name.trim()) : [];
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    try {
      await api('/api/environment-policy', { method: 'PUT', body: { allowlist } });
      notify('Workspace environment allowlist saved. New verification runs will use it.');
      await renderSettings();
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function saveResourceBudget(event) {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Resource budget form is unavailable.');
    const data = new FormData(form);
    const budget = {
      maxConcurrency: Number(data.get('maxConcurrency')),
      maxCheckTimeoutSeconds: Number(data.get('maxCheckTimeoutSeconds')),
      maxOutputBytes: Number(data.get('maxOutputBytes')),
      maxChecksPerRun: Number(data.get('maxChecksPerRun')),
    };
    for (const [key, minimum, maximum] of [
      ['maxConcurrency', 1, 8],
      ['maxCheckTimeoutSeconds', 1, 1800],
      ['maxOutputBytes', 1024, 16777216],
      ['maxChecksPerRun', 1, 500],
    ]) {
      if (!Number.isSafeInteger(budget[key]) || budget[key] < minimum || budget[key] > maximum) {
        notify(key + ' is outside its permitted range.', 'error');
        return;
      }
    }
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    try {
      const result = await api('/api/resource-budget', { method: 'PUT', body: budget });
      state.resourceBudget = result.resourceBudget;
      notify('Workspace execution budget saved.');
      await renderSettings();
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Settings form is unavailable.');
    const data = new FormData(form);
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    try {
      const result = await api('/api/settings', {
        method: 'PUT',
        body: {
          workspacePath: data.get('workspacePath'),
          theme: data.get('theme'),
          sessionTimeoutMinutes: Number(data.get('sessionTimeoutMinutes')),
          morningStart: data.get('morningStart'),
          afternoonStart: data.get('afternoonStart'),
          eveningStart: data.get('eveningStart'),
        },
      });
      state.settings = result.settings;
      applyTheme();
      notify('Workspace settings saved.');
      await renderSettings();
    } catch (error) { notify(error.message, 'error'); }
    finally { button.disabled = false; }
  }

  async function saveProfile(event) {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Profile form is unavailable.');
    const data = new FormData(form);
    const button = $('button[type="submit"]', form);
    button.disabled = true;
    try {
      const result = await api('/api/auth/profile', {
        method: 'PUT',
        body: { displayName: data.get('displayName') },
      });
      state.user = result.user;
      $('#sidebar-user').textContent = result.user.displayName.toUpperCase();
      notify('Local owner profile updated.');
      await renderSettings();
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function updatePassword(event) {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) throw new Error('Password form is unavailable.');
    const data = new FormData(form);
    if (data.get('newPassword') !== data.get('confirmPassword')) {
      notify('New password confirmation does not match.', 'error');
      return;
    }
    try {
      await api('/api/auth/password', { method: 'POST', body: Object.fromEntries(data.entries()) });
      showAuth(false, 'Password updated. Sign in again with your new password.');
    } catch (error) { notify(error.message, 'error'); }
  }

  function renderRunLinks(run) {
    if (!run) return emptyState('No run selected', 'Start a verification or a project script.');
    return '<div class="run-mini">' + badge(run.status) + '<strong>' + escapeHtml(run.profile) + '</strong><small>' + escapeHtml(run.id) + '</small></div>';
  }

  function renderSettingsQuick() {
    const settings = state.settings || {};
    return '<div class="settings-pill">' + escapeHtml(settings.theme || 'auto') + ' theme · ' + escapeHtml(settings.sessionTimeoutMinutes || 60) + ' min idle</div>';
  }

  async function refreshPage() {
    await renderCurrentPage();
  }

  pageContent.addEventListener('click', async (event) => {
    const route = event.target.closest('[data-route]');
    if (route) {
      event.preventDefault();
      navigate(route.dataset.route.replace(/^\//, ''));
      return;
    }
    const actionElement = event.target.closest('[data-action]');
    if (!actionElement) return;
    const action = actionElement.dataset.action;
    try {
      if (action === 'check-updates') {
        await renderUpdates();
        notify('Update status refreshed.');
      } else if (action === 'apply-update') {
        await applyUpdateFromCenter();
      } else if (action === 'copy') {
        await navigator.clipboard.writeText(actionElement.dataset.copy || '');
        notify('Copied.');
      } else if (action === 'refresh-page') {
        await refreshPage();
      } else if (action === 'reset-roadmap') {
        const search = $('#roadmap-search');
        const status = $('#roadmap-status');
        const domain = $('#roadmap-domain');
        if (search) search.value = '';
        if (status) status.value = 'all';
        if (domain) domain.value = 'all';
        await refreshRoadmapResults();
      } else if (action === 'run-plan') {
        await startVerification();
      } else if (action === 'profile-select-all') {
        const form = $('#execution-profile-form');
        if (form) $$('input[name="profile-check"]', form).forEach((input, index) => { input.checked = index < 100; });
        if (form && $$('input[name="profile-check"]', form).length > 100) notify('Selected the first 100 discovered checks. A saved profile is limited to 100.', 'info');
      } else if (action === 'edit-profile') {
        await editSavedProfile(actionElement.dataset.name);
      } else if (action === 'cancel-profile-edit') {
        await cancelProfileEdit();
      } else if (action === 'run-profile') {
        await runSavedProfile(actionElement.dataset.name);
      } else if (action === 'delete-profile') {
        await deleteSavedProfile(actionElement.dataset.name);
      } else if (action === 'cancel-run') {
        await api('/api/verification-runs/' + encodeURIComponent(actionElement.dataset.id) + '/cancel', { method: 'POST', body: {} });
        notify('Cancellation requested.');
        await renderExecution();
      } else if (action === 'open-trace') {
        await openTrace(actionElement.dataset.id);
      } else if (action === 'compare-traces') {
        await compareTraceRuns();
      } else if (action === 'export-trace') {
        await exportTrace(actionElement.dataset.id, actionElement.dataset.format || 'json');
      } else if (action === 'export-plan') {
        await exportCurrentPlan();
      } else if (action === 'select-run') {
        state.activeRunId = actionElement.dataset.id;
        await renderExecution();
      } else if (action === 'run-script') {
        await runProjectScript(actionElement.dataset.name, actionElement.dataset.command);
      } else if (action === 'remove-policy') {
        await savePolicyRule(actionElement.dataset.effect, 'remove', actionElement.dataset.pattern);
      } else if (action === 'review-ai-plan') {
        if (!state.aiPlanDraft) throw new Error('There is no local AI draft to review.');
        state.planner = { profile: state.aiPlanDraft.profile, timeout: 120, retries: 0 };
        navigate('planner');
      } else if (action === 'use-prompt') {
        await useSuggestedPrompt(actionElement.dataset.prompt);
      } else if (action === 'browse-workspace') {
        await openWorkspaceBrowser('settings-workspace');
      } else if (action === 'open-directory') {
        await renderFiles(actionElement.dataset.path, null);
      } else if (action === 'open-file') {
        await renderFiles(undefined, actionElement.dataset.path);
      } else if (action === 'refresh-files') {
        await renderFiles(state.fileExplorer?.path || '');
      } else if (action === 'preview-file') {
        await previewFileEdit();
      } else if (action === 'review-file-ai') {
        await askFileAssistant();
      } else if (action === 'dismiss-file-ai') {
        if (state.fileExplorer) {
          state.fileExplorer.aiReview = null;
          renderFilesPage();
        }
      } else if (action === 'build-candidate') {
        await buildCandidate();
      } else if (action === 'verify-candidate') {
        await verifyCandidate(actionElement.dataset.id);
      } else if (action === 'refresh-github-deployments') {
        state.refreshingGitHubDeployments = true;
        await renderDeployments();
        try {
          state.githubDeployments = await api('/api/deployment/github');
        } finally {
          state.refreshingGitHubDeployments = false;
          await renderDeployments();
        }
      } else if (action === 'lock-vault') {
        clearCredentialVaultMemory();
        renderCredentials();
        notify('Credential vault locked.');
      } else if (action === 'reveal-credential') {
        await revealCredential(actionElement.dataset.id);
      } else if (action === 'hide-credential') {
        state.revealedCredential = null;
        renderCredentials();
      } else if (action === 'delete-credential') {
        await removeCredential(actionElement.dataset.id);
      } else if (action === 'save-file') {
        await saveFileEdit();
      } else if (action === 'discard-file') {
        if (state.fileExplorer?.file) {
          state.fileExplorer.draft = state.fileExplorer.file.content;
          state.fileExplorer.dirty = false;
          state.fileExplorer.preview = null;
          renderFilesPage();
        }
      } else if (action === 'logout') {
        await signOut();
      }
    } catch (error) {
      notify(error.message, 'error');
    }
  });

  pageContent.addEventListener('input', (event) => {
    if (event.target.id === 'roadmap-search') {
      window.clearTimeout(state.roadmapTimer);
      state.roadmapTimer = window.setTimeout(() => { void refreshRoadmapResults(); }, 180);
    }
    if (event.target.id === 'trace-filter') {
      const term = event.target.value.toLowerCase();
      const list = $('#trace-list');
      if (list) list.querySelectorAll('.trace-row').forEach((row) => {
        row.hidden = !row.textContent.toLowerCase().includes(term);
      });
    }
    if (event.target.id === 'file-editor' && state.fileExplorer?.file) {
      state.fileExplorer.draft = event.target.value;
      state.fileExplorer.dirty = state.fileExplorer.draft !== state.fileExplorer.file.content;
      state.fileExplorer.preview = null;
      const stateLabel = $('#file-draft-state');
      if (stateLabel) stateLabel.textContent = state.fileExplorer.dirty ? 'Draft changed · preview required' : 'Original version loaded';
      const preview = $('#preview-file');
      if (preview) preview.disabled = !state.fileExplorer.dirty;
      const save = $('#save-file');
      if (save) save.disabled = true;
      const discard = $('[data-action="discard-file"]');
      if (discard) discard.disabled = !state.fileExplorer.dirty;
      const badgeNode = $('.file-editor-header .status-badge');
      if (badgeNode) {
        badgeNode.className = 'status-badge ' + (state.fileExplorer.dirty ? 'pending' : 'good');
        badgeNode.textContent = state.fileExplorer.dirty ? 'UNSAVED CHANGES' : 'IN SYNC';
      }
    }
  });

  pageContent.addEventListener('change', (event) => {
    if (event.target.name === 'profile' && event.target.form?.id === 'execution-profile-form') {
      void refreshProfileChecks(event.target.form).catch((error) => notify(error.message, 'error'));
    }
    if (event.target.id === 'roadmap-status' || event.target.id === 'roadmap-domain') {
      window.clearTimeout(state.roadmapTimer);
      void refreshRoadmapResults();
    }
  });

  pageContent.addEventListener('submit', async (event) => {
    const form = event.target;
    try {
      if (form.id === 'cli-command-form') {
        event.preventDefault();
        await executeCliCommand(form);
      } else if (form.id === 'execution-profile-form') {
        await saveExecutionProfile(event);
      } else if (form.id === 'planner-form') {
        event.preventDefault();
        const data = new FormData(form);
        const nextProfile = data.get('profile');
        if (state.aiPlanDraft && state.aiPlanDraft.profile !== nextProfile) state.aiPlanDraft = null;
        state.planner = {
          profile: nextProfile,
          timeout: Math.min(1800, Math.max(1, Number(data.get('timeout')) || 120)),
          retries: Math.min(3, Math.max(0, Number(data.get('retries')) || 0)),
        };
        await renderPlanner();
      } else if (form.id === 'policy-rule-form') {
        event.preventDefault();
        const data = new FormData(form);
        await savePolicyRule(data.get('effect'), 'add', String(data.get('pattern')).toLowerCase());
      } else if (form.id === 'policy-evaluate-form') {
        event.preventDefault();
        const data = new FormData(form);
        await evaluatePolicy(data.get('tool'));
      } else if (form.id === 'ai-plan-form') {
        event.preventDefault();
        await draftLocalAiPlan(form);
      } else if (form.id === 'ai-form') {
        event.preventDefault();
        const data = new FormData(form);
        await askLocalAi(data.get('model'), data.get('prompt'));
      } else if (form.id === 'ai-evaluation-form') {
        event.preventDefault();
        await runAiEvaluation(form);
      } else if (form.id === 'settings-form') {
        await saveSettings(event);
      } else if (form.id === 'resource-budget-form') {
        await saveResourceBudget(event);
      } else if (form.id === 'environment-policy-form') {
        await saveEnvironmentPolicy(event);
      } else if (form.id === 'credential-unlock-form') {
        await unlockCredentialVault(event);
      } else if (form.id === 'credential-form') {
        await createCredential(event);
      } else if (form.id === 'profile-form') {
        await saveProfile(event);
      } else if (form.id === 'password-form') {
        await updatePassword(event);
      }
    } catch (error) {
      event.preventDefault();
      notify(error.message, 'error');
    }
  });

  $('#setup-workspace-browse').addEventListener('click', () => {
    void openWorkspaceBrowser('setup-workspace');
  });

  $('#dialog-root').addEventListener('click', async (event) => {
    const actionElement = event.target.closest('button[data-action]');
    if (!actionElement) {
      if (event.target.classList.contains('modal-backdrop')) closeWorkspaceBrowser();
      return;
    }
    const action = actionElement.dataset.action;
    try {
      if (action === 'browse-cancel' || action === 'browse-backdrop') {
        closeWorkspaceBrowser();
      } else if (action === 'browse-up' || action === 'browse-folder') {
        await browseWorkspaceDirectory(actionElement.dataset.path);
      } else if (action === 'browse-select') {
        const input = document.getElementById(state.workspaceBrowseTarget);
        if (!input) throw new Error('The workspace field is no longer available.');
        input.value = actionElement.dataset.path;
        closeWorkspaceBrowser();
        notify('Workspace folder selected.');
      }
    } catch (error) {
      notify(error.message, 'error');
    }
  });

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLocaleLowerCase() === 'k') {
      event.preventDefault();
      if (commandPalette.open) closeCommandPalette();
      else openCommandPalette();
      return;
    }
    if (commandPalette.open) {
      if (event.key === 'ArrowDown' && state.commandResults.length) {
        event.preventDefault();
        state.commandIndex = (state.commandIndex + 1) % state.commandResults.length;
        updateCommandPalette();
      } else if (event.key === 'ArrowUp' && state.commandResults.length) {
        event.preventDefault();
        state.commandIndex = (state.commandIndex - 1 + state.commandResults.length) % state.commandResults.length;
        updateCommandPalette();
      } else if (event.key === 'Enter' && state.commandResults.length) {
        event.preventDefault();
        executePaletteCommand(state.commandResults[state.commandIndex].id);
      }
      return;
    }
    const target = event.target;
    const editingText = target instanceof HTMLElement
      && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
    const shortcutHelpKey = event.key === '?' || (event.code === 'Slash' && event.shiftKey);
    if (shortcutHelpKey && !event.ctrlKey && !event.metaKey && !event.altKey && !editingText) {
      event.preventDefault();
      openKeyboardShortcuts();
      return;
    }
    if (event.key === 'Escape' && $('#dialog-root').firstChild) closeWorkspaceBrowser();
    if (routeName() === 'credentials' && state.vaultPassword) scheduleCredentialVaultLock();
  });

  document.addEventListener('pointerdown', () => {
    if (routeName() === 'credentials' && state.vaultPassword) scheduleCredentialVaultLock();
  }, { passive: true });

  document.addEventListener('input', () => {
    if (routeName() === 'credentials' && state.vaultPassword) scheduleCredentialVaultLock();
  }, { passive: true });

  document.addEventListener('click', (event) => {
    const route = event.target.closest('[data-route]');
    if (route && !pageContent.contains(route)) {
      event.preventDefault();
      navigate(route.dataset.route.replace(/^\//, ''));
    }
  });

  window.addEventListener('popstate', () => {
    if (routeName() !== 'credentials') clearCredentialVaultMemory();
    if (routeName() !== 'files' && state.fileExplorer?.dirty
      && !window.confirm('Leave the file editor and discard your unsaved draft?')) {
      history.pushState({}, '', '/files');
      return;
    }
    void renderCurrentPage();
  });
  $('#setup-form').addEventListener('submit', setupAccount);
  $('#setup-form').addEventListener('click', (event) => {
    const next = event.target.closest('[data-onboarding-next]');
    const back = event.target.closest('[data-onboarding-back]');
    if (next) {
      event.preventDefault();
      moveSetupStep(1);
    } else if (back) {
      event.preventDefault();
      moveSetupStep(-1);
    }
  });
  $('#login-form').addEventListener('submit', signIn);
  $('#logout').addEventListener('click', signOut);
  $('#refresh-page').addEventListener('click', refreshPage);
  commandPaletteToggle.addEventListener('click', openCommandPalette);
  commandPaletteClose.addEventListener('click', closeCommandPalette);
  commandPaletteSearch.addEventListener('input', () => {
    state.commandIndex = 0;
    updateCommandPalette();
  });
  commandPaletteResults.addEventListener('click', (event) => {
    const result = event.target.closest('[data-command-id]');
    if (result) executePaletteCommand(result.dataset.commandId);
  });
  commandPalette.addEventListener('click', (event) => {
    if (event.target === commandPalette) closeCommandPalette();
  });
  keyboardShortcutsClose.addEventListener('click', closeKeyboardShortcuts);
  keyboardShortcuts.addEventListener('click', (event) => {
    if (event.target === keyboardShortcuts) closeKeyboardShortcuts();
  });
  $('#theme-toggle').addEventListener('click', async () => {
    if (!state.settings) return;
    const cycle = ['morning', 'afternoon', 'evening'];
    const current = document.documentElement.dataset.theme;
    state.settings.theme = cycle[(cycle.indexOf(current) + 1) % cycle.length];
    try {
      const result = await api('/api/settings', {
        method: 'PUT',
        body: { theme: state.settings.theme },
      });
      state.settings = result.settings;
      applyTheme();
      notify('Appearance changed.');
    } catch (error) { notify(error.message, 'error'); }
  });

  boot();
})();
