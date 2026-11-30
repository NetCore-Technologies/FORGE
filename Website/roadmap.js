(() => {
  const search = document.getElementById('roadmap-search');
  const status = document.getElementById('roadmap-status');
  const domainFilter = document.getElementById('roadmap-domain');
  const reset = document.getElementById('roadmap-reset');
  const list = document.getElementById('roadmap-domains');
  const count = document.getElementById('roadmap-match-count');
  const error = document.getElementById('roadmap-error');
  const total = document.getElementById('roadmap-total');
  const complete = document.getElementById('roadmap-complete');
  const pending = document.getElementById('roadmap-pending');
  const percent = document.getElementById('roadmap-percent');

  if (![search, status, domainFilter, reset, list, count, error, total, complete, pending, percent].every(Boolean)) return;

  const element = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = String(value);
    return node;
  };

  function render(data) {
    const query = search.value.trim().toLocaleLowerCase();
    const state = status.value;
    const selectedDomain = domainFilter.value;
    let visible = 0;
    let visibleComplete = 0;
    const fragment = document.createDocumentFragment();

    for (const domain of data.domains) {
      if (selectedDomain !== 'all' && String(domain.number) !== selectedDomain) continue;
      const matches = domain.features.filter((feature) => {
        const searchable = ('F' + String(feature.id).padStart(4, '0') + ' ' + feature.title).toLocaleLowerCase();
        return (!query || searchable.includes(query))
          && (state === 'all' || (state === 'complete' ? feature.complete : !feature.complete));
      });
      if (!matches.length) continue;
      visible += matches.length;
      visibleComplete += matches.filter((feature) => feature.complete).length;

      const card = element('details', 'roadmap-domain');
      card.open = Boolean(query || state !== 'all' || selectedDomain !== 'all');
      const summary = element('summary', 'roadmap-domain-summary');
      const heading = element('div', 'roadmap-domain-heading');
      heading.append(
        element('span', 'roadmap-domain-index', 'DOMAIN ' + String(domain.number).padStart(2, '0')
          + ' · ' + String((domain.number - 1) * 50 + 1).padStart(4, '0')
          + '–' + String(domain.number * 50).padStart(4, '0')),
        element('strong', 'roadmap-domain-title', domain.title),
      );
      const meter = element('div', 'roadmap-domain-meter');
      const domainComplete = domain.features.filter((feature) => feature.complete).length;
      const progress = document.createElement('progress');
      progress.max = domain.features.length;
      progress.value = domainComplete;
      progress.setAttribute('aria-label', domain.title + ': ' + domainComplete + ' of ' + domain.features.length + ' complete');
      meter.append(
        element('span', 'roadmap-domain-progress', domainComplete + ' / ' + domain.features.length + ' complete'),
        progress,
        element('span', 'roadmap-domain-visible', matches.length + ' shown'),
      );
      summary.append(heading, meter);
      card.append(summary);

      const entries = element('ul', 'roadmap-feature-list');
      for (const feature of matches) {
        const item = element('li', 'roadmap-feature' + (feature.complete ? ' is-complete' : ' is-planned'));
        item.append(
          element('code', 'roadmap-feature-id', 'F' + String(feature.id).padStart(4, '0')),
          element('span', 'roadmap-feature-title', feature.title),
          element('span', 'roadmap-feature-status', feature.complete ? 'IMPLEMENTED' : 'PLANNED'),
        );
        entries.append(item);
      }
      card.append(entries);
      fragment.append(card);
    }
    list.replaceChildren(fragment);
    count.textContent = 'Showing ' + visible.toLocaleString() + ' of ' + data.totalFeatures.toLocaleString()
      + ' features · ' + visibleComplete.toLocaleString() + ' implemented in this view';
    if (!visible) list.append(element('p', 'roadmap-empty', 'No roadmap features match these filters. Reset the controls to see the full roadmap.'));
  }

  fetch('roadmap-data.json', { cache: 'no-store' })
    .then((response) => {
      if (!response.ok) throw new Error('Roadmap data could not be loaded (' + response.status + ').');
      return response.json();
    })
    .then((data) => {
      if (!data || data.schemaVersion !== 1 || !Array.isArray(data.domains)
        || data.totalFeatures !== 1000 || data.domains.length !== 20) {
        throw new Error('Roadmap data has an unsupported or incomplete schema.');
      }
      total.textContent = data.totalFeatures.toLocaleString();
      complete.textContent = data.completedFeatures.toLocaleString();
      pending.textContent = (data.totalFeatures - data.completedFeatures).toLocaleString();
      percent.textContent = Math.round(data.completedFeatures / data.totalFeatures * 100) + '%';
      for (const domain of data.domains) {
        const option = element('option', '', String(domain.number).padStart(2, '0') + ' · ' + domain.title);
        option.value = String(domain.number);
        domainFilter.append(option);
      }
      render(data);
      search.addEventListener('input', () => render(data));
      status.addEventListener('change', () => render(data));
      domainFilter.addEventListener('change', () => render(data));
      reset.addEventListener('click', () => {
        search.value = '';
        status.value = 'all';
        domainFilter.value = 'all';
        render(data);
      });
      search.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          search.value = '';
          render(data);
        }
      });
    })
    .catch((cause) => {
      error.textContent = 'Feature map unavailable: ' + cause.message;
      error.hidden = false;
      count.textContent = 'The master roadmap remains available in docs/ROADMAP.md on GitHub.';
    });
})();
