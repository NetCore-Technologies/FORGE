(() => {
  'use strict';
  const endpoint = 'https://api.github.com/repos/NetCore-Technologies/FORGE/releases/latest';
  const el = {
    version: document.getElementById('downloads-version'), date: document.getElementById('downloads-date'),
    status: document.getElementById('downloads-status'), count: document.getElementById('downloads-count'),
    assets: document.getElementById('downloads-assets'), filter: document.getElementById('downloads-filter'),
    search: document.getElementById('downloads-search'), refresh: document.getElementById('downloads-refresh'),
  };
  let assets = [];
  let digests = new Map();
  const classify = (name) => {
    if (/SHA256SUMS|\.(asc|sig|spdx\.json|intoto\.json)$/i.test(name) || /provenance|attestation|sbom/i.test(name)) return 'Integrity';
    if (/windows|win32|\.exe$|\.msi$|\.ps1$|\.bat$/i.test(name)) return 'Windows';
    if (/macos|darwin|\.dmg$|\.pkg$/i.test(name)) return 'macOS';
    if (/linux|\.deb$|\.appimage$/i.test(name) || /forge-(install-apt|apt)\.sh$/i.test(name)) return 'Linux';
    if (/\.tgz$|\.tar\.gz$|\.zip$/i.test(name)) return 'Portable';
    return 'Other';
  };
  const sizeText = (size) => {
    if (!Number.isFinite(size) || size < 0) return 'Size unavailable';
    if (!size) return '0 bytes';
    const unit = Math.min(Math.floor(Math.log(size) / Math.log(1024)), 3);
    return (size / (1024 ** unit)).toFixed(unit ? 1 : 0) + ' ' + ['B','KB','MB','GB'][unit];
  };
  const node = (tag, cls, value) => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    item.textContent = value;
    return item;
  };
  const readManifests = async (items) => {
    await Promise.all(items.filter((asset) => /^SHA256SUMS(?:-extra)?$/.test(asset.name)).map(async (asset) => {
      try {
        const response = await fetch(asset.browser_download_url, { cache: 'no-store' });
        if (!response.ok) return;
        for (const line of (await response.text()).split(/\r?\n/)) {
          const match = line.match(/^([a-f0-9]{64})\s+\*?(.+?)\s*$/i);
          if (match) digests.set(match[2], match[1].toLowerCase());
        }
      } catch { /* Fall back to GitHub's per-asset digest. */ }
    }));
  };
  const cardFor = (asset) => {
    const category = classify(asset.name);
    const card = node('article', 'download-card', '');
    card.dataset.category = category;
    const header = document.createElement('div');
    header.className = 'download-card__header';
    header.append(node('span', 'tag', category), node('span', 'download-card__size', sizeText(asset.size)));
    const updated = asset.updated_at ? new Date(asset.updated_at) : null;
    const meta = node('p', 'download-card__meta',
      updated && !Number.isNaN(updated.valueOf()) ? 'Updated ' + updated.toLocaleString() : 'Official release asset');
    const digestFromApi = typeof asset.digest === 'string' && /^sha256:[a-f0-9]{64}$/i.test(asset.digest)
      ? asset.digest.slice(7).toLowerCase() : null;
    const digest = digestFromApi || digests.get(asset.name);
    const digestRow = document.createElement('div');
    digestRow.className = 'download-card__digest';
    digestRow.append(node('code', '', digest ? 'SHA-256  ' + digest : 'Digest unavailable'));
    if (digest) {
      const copy = node('button', 'download-copy', 'Copy digest');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(digest); copy.textContent = 'Copied'; }
        catch { copy.textContent = 'Copy unavailable'; }
      });
      digestRow.append(copy);
    }
    const link = node('a', 'button primary download-card__link', 'Download asset ↗');
    link.href = asset.browser_download_url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    card.append(header, node('h3', 'download-card__name', asset.name), meta, digestRow, link);
    return card;
  };
  const render = () => {
    const filter = el.filter.value;
    const query = el.search.value.trim().toLowerCase();
    const matches = assets.filter((asset) =>
      (filter === 'all' || classify(asset.name) === filter) && (!query || asset.name.toLowerCase().includes(query)));
    el.assets.replaceChildren();
    if (!matches.length) el.assets.append(node('p', 'download-empty',
      assets.length ? 'No published assets match this filter.' : 'No downloadable assets are attached to this release.'));
    else for (const asset of matches) el.assets.append(cardFor(asset));
    el.count.textContent = 'Showing ' + matches.length + ' of ' + assets.length + ' published assets.';
  };
  const load = async () => {
    el.refresh.disabled = true;
    el.status.textContent = 'Checking the official GitHub Releases API…';
    try {
      const response = await fetch(endpoint, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
      if (response.status === 404) {
        el.version.textContent = 'NO PUBLISHED RELEASE';
        el.date.textContent = 'SOURCE INSTALL AVAILABLE';
        el.status.textContent = 'No release has been published yet. This catalogue will populate when one is available.';
        assets = [];
        render();
        return;
      }
      if (!response.ok) throw new Error('GitHub returned HTTP ' + response.status + '.');
      const release = await response.json();
      assets = Array.isArray(release.assets) ? release.assets : [];
      digests = new Map();
      await readManifests(assets);
      el.version.textContent = release.tag_name || release.name || 'LATEST RELEASE';
      const published = release.published_at ? new Date(release.published_at) : null;
      el.date.textContent = published && !Number.isNaN(published.valueOf())
        ? 'PUBLISHED ' + published.toLocaleDateString() : 'PUBLISHED RELEASE';
      el.status.textContent = (release.name || release.tag_name || 'Latest release') + ' · '
        + assets.length + ' actual asset(s) · ' + (release.prerelease ? 'pre-release' : 'release');
      render();
    } catch (error) {
      el.status.textContent = 'Could not load releases: ' + (error instanceof Error ? error.message : 'Unknown error')
        + ' Open the official GitHub Releases page to inspect downloads.';
      el.assets.replaceChildren();
      const link = node('a', 'text-link', 'Open FORGE releases ↗');
      link.href = 'https://github.com/NetCore-Technologies/FORGE/releases';
      el.assets.append(link);
    } finally { el.refresh.disabled = false; }
  };
  el.filter.addEventListener('change', render);
  el.search.addEventListener('input', render);
  el.refresh.addEventListener('click', load);
  load();
})();
