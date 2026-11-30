import { spawnSync } from 'node:child_process';

const IMAGE_REFERENCE = /^ghcr\.io\/netcore-technologies\/forge@(sha256:[a-f0-9]{64})$/;
const INDEX_MEDIA_TYPES = new Set([
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
]);
const IMAGE_MEDIA_TYPES = new Set([
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
]);
const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const PLATFORM_PART = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const DEFAULT_REQUIRED_PLATFORMS = Object.freeze(['linux/amd64', 'linux/arm64']);

function normalizeRequiredPlatforms(requiredPlatforms) {
  if (!Array.isArray(requiredPlatforms) || requiredPlatforms.length === 0 || requiredPlatforms.length > 32) {
    throw new TypeError('Required platforms must contain between 1 and 32 platform names.');
  }
  const normalized = [];
  const seen = new Set();
  for (const item of requiredPlatforms) {
    if (typeof item !== 'string') throw new TypeError('Each platform must use os/architecture[/variant] syntax.');
    const parts = item.split('/');
    if ((parts.length !== 2 && parts.length !== 3) || parts.some((part) => !PLATFORM_PART.test(part))) {
      throw new TypeError('Invalid platform "' + item + '"; expected os/architecture[/variant].');
    }
    const base = parts.slice(0, 2).join('/');
    if (seen.has(base)) throw new TypeError('Required platform list contains a duplicate OS/architecture: ' + base + '.');
    seen.add(base);
    normalized.push(parts.join('/'));
  }
  return normalized;
}

function failure(reference, digest, requiredPlatforms, error) {
  return {
    ok: false,
    reference,
    digest,
    requiredPlatforms,
    verifiedPlatforms: [],
    attestationManifests: 0,
    descriptorCount: 0,
    error,
  };
}

function diagnostic(result) {
  const detail = result?.error?.message || result?.stderr || result?.stdout || 'Docker Buildx manifest inspection failed';
  return String(detail).replace(/\s+/g, ' ').trim().slice(0, 400);
}

export function parseContainerManifest({ reference, rawManifest, requiredPlatforms = DEFAULT_REQUIRED_PLATFORMS } = {}) {
  const match = typeof reference === 'string' ? IMAGE_REFERENCE.exec(reference) : null;
  if (!match) throw new TypeError('Expected the official FORGE image by immutable digest (SHA-256): ghcr.io/netcore-technologies/forge@sha256:<64 lowercase hex characters>.');
  const platforms = normalizeRequiredPlatforms(requiredPlatforms);

  let manifest;
  try {
    manifest = typeof rawManifest === 'string' ? JSON.parse(rawManifest) : rawManifest;
  } catch {
    return failure(reference, match[1], platforms, 'Docker Buildx returned malformed JSON for the image manifest index.');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return failure(reference, match[1], platforms, 'Image manifest index must be a JSON object.');
  }
  if (manifest.schemaVersion !== 2 || !INDEX_MEDIA_TYPES.has(manifest.mediaType)) {
    return failure(reference, match[1], platforms, 'Image reference is not a supported OCI image index or Docker manifest list.');
  }
  if (!Array.isArray(manifest.manifests) || manifest.manifests.length === 0 || manifest.manifests.length > 64) {
    return failure(reference, match[1], platforms, 'Image index must contain between 1 and 64 manifest descriptors.');
  }

  const verifiedPlatforms = [];
  const seenDescriptors = new Set();
  let attestationManifests = 0;
  for (const descriptor of manifest.manifests) {
    if (!descriptor || typeof descriptor !== 'object' || !DIGEST_PATTERN.test(descriptor.digest || '')) {
      return failure(reference, match[1], platforms, 'Image index contains a malformed manifest descriptor or digest.');
    }
    if (!IMAGE_MEDIA_TYPES.has(descriptor.mediaType)) {
      return failure(reference, match[1], platforms, 'Image index contains a descriptor with an unsupported image media type.');
    }
    const platform = descriptor.platform;
    if (!platform || typeof platform !== 'object'
      || typeof platform.os !== 'string' || typeof platform.architecture !== 'string') {
      return failure(reference, match[1], platforms, 'Image index contains a descriptor without a valid platform object.');
    }

    if (platform.os === 'unknown' && platform.architecture === 'unknown'
      && descriptor.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest') {
      attestationManifests += 1;
      continue;
    }
    if (platform.os === 'unknown' || platform.architecture === 'unknown') {
      return failure(reference, match[1], platforms, 'Image index contains an unknown/malformed platform descriptor that is not a Buildx attestation.');
    }
    if (!PLATFORM_PART.test(platform.os) || !PLATFORM_PART.test(platform.architecture)
      || (platform.variant !== undefined && (typeof platform.variant !== 'string' || !PLATFORM_PART.test(platform.variant)))) {
      return failure(reference, match[1], platforms, 'Image index contains an unsupported or malformed platform descriptor.');
    }

    const canonical = [platform.os, platform.architecture, ...(platform.variant ? [platform.variant] : [])].join('/');
    const base = [platform.os, platform.architecture].join('/');
    if (seenDescriptors.has(base)) {
      return failure(reference, match[1], platforms, 'Image index contains a duplicate platform descriptor: ' + canonical + '.');
    }
    seenDescriptors.add(base);
    verifiedPlatforms.push(canonical);
  }

  const missing = platforms.filter((required) => {
    const [requiredOs, requiredArchitecture, requiredVariant] = required.split('/');
    const available = verifiedPlatforms.find((candidate) => {
      const [os, architecture, variant] = candidate.split('/');
      return os === requiredOs && architecture === requiredArchitecture
        && (requiredVariant === undefined || variant === requiredVariant);
    });
    return available === undefined;
  });
  if (missing.length) {
    return failure(reference, match[1], platforms, 'Image index is missing required platform(s): ' + missing.join(', ') + '.');
  }

  return {
    ok: true,
    reference,
    digest: match[1],
    requiredPlatforms: platforms,
    verifiedPlatforms,
    attestationManifests,
    descriptorCount: manifest.manifests.length,
    error: null,
  };
}

export function verifyContainerManifest({
  reference,
  requiredPlatforms = DEFAULT_REQUIRED_PLATFORMS,
  run = spawnSync,
} = {}) {
  const match = typeof reference === 'string' ? IMAGE_REFERENCE.exec(reference) : null;
  if (!match) throw new TypeError('Expected the official FORGE image by immutable digest (SHA-256): ghcr.io/netcore-technologies/forge@sha256:<64 lowercase hex characters>.');
  const platforms = normalizeRequiredPlatforms(requiredPlatforms);
  if (typeof run !== 'function') throw new TypeError('Docker Buildx command runner must be a function.');

  let result;
  try {
    result = run('docker', ['buildx', 'imagetools', 'inspect', '--raw', reference], {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      shell: false,
    });
  } catch (cause) {
    return failure(reference, match[1], platforms, 'Could not start Docker Buildx: ' + String(cause?.message || cause).slice(0, 300));
  }
  if (result?.error || result?.status !== 0) {
    return failure(reference, match[1], platforms, 'Docker Buildx did not inspect the published image manifest: ' + diagnostic(result));
  }
  return parseContainerManifest({ reference, rawManifest: result.stdout || '', requiredPlatforms: platforms });
}
