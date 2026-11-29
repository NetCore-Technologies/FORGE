import { spawnSync } from 'node:child_process';

const IMAGE_NAME = 'ghcr.io/netcore-technologies/forge';
const IMAGE_REFERENCE = /^ghcr\.io\/netcore-technologies\/forge@(sha256:[a-f0-9]{64})$/;
const IDENTITY_PREFIX = 'https://github.com/NetCore-Technologies/FORGE/.github/workflows/container-publish.yml@';
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const RELEASE_TAG = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function isTrustedIdentity(identity) {
  if (typeof identity !== 'string' || !identity.startsWith(IDENTITY_PREFIX)) return false;
  const ref = identity.slice(IDENTITY_PREFIX.length);
  return ref === 'refs/heads/latest/development'
    || (ref.startsWith('refs/tags/') && RELEASE_TAG.test(ref.slice('refs/tags/'.length)));
}

function failed(reference, identity, error) {
  return {
    ok: false,
    reference,
    identity,
    issuer: OIDC_ISSUER,
    verification: 'sigstore-keyless-cosign',
    signatureCount: 0,
    error,
  };
}

function diagnostic(result) {
  const detail = result?.error?.message || result?.stderr || result?.stdout || 'Cosign verification failed';
  return String(detail).replace(/\s+/g, ' ').trim().slice(0, 400);
}

export function verifyContainerSignature({ reference, identity, run = spawnSync } = {}) {
  const match = typeof reference === 'string' ? IMAGE_REFERENCE.exec(reference) : null;
  if (!match) {
    throw new TypeError('Image reference must be ghcr.io/netcore-technologies/forge@sha256:<64 lowercase hex characters>.');
  }
  if (!isTrustedIdentity(identity)) {
    throw new TypeError('Identity must be the FORGE container-publish workflow on latest/development or a v-prefixed release tag.');
  }
  if (typeof run !== 'function') throw new TypeError('Cosign command runner must be a function.');

  let result;
  try {
    result = run('cosign', [
      'verify',
      '--certificate-identity', identity,
      '--certificate-oidc-issuer', OIDC_ISSUER,
      reference,
    ], {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      shell: false,
    });
  } catch (cause) {
    return failed(reference, identity, 'Could not start Cosign: ' + String(cause?.message || cause).slice(0, 300));
  }

  if (result?.error || result?.status !== 0) {
    return failed(reference, identity, 'Cosign did not verify a trusted signature: ' + diagnostic(result));
  }

  let signatures;
  try {
    signatures = JSON.parse(result.stdout || 'null');
  } catch {
    return failed(reference, identity, 'Cosign returned malformed verification output; refusing to trust an unparseable result.');
  }
  if (!Array.isArray(signatures) || signatures.length === 0) {
    return failed(reference, identity, 'Cosign returned no verified signature payloads.');
  }

  const digest = match[1];
  const payloadsMatch = signatures.every((entry) => {
    const critical = entry?.critical || entry?.Critical;
    const image = critical?.image || critical?.Image;
    const payloadType = critical?.type || critical?.Type;
    const payloadDigest = image?.['docker-manifest-digest'] || image?.['Docker-manifest-digest'];
    return (payloadType === 'cosign container image signature'
      || payloadType === 'https://sigstore.dev/cosign/sign/v1')
      && payloadDigest === digest;
  });
  if (!payloadsMatch) {
    return failed(reference, identity, 'Verified Cosign payloads do not bind the exact digest from the requested immutable manifest with a supported image-signature type.');
  }

  return {
    ok: true,
    image: IMAGE_NAME,
    digest,
    reference,
    identity,
    issuer: OIDC_ISSUER,
    verification: 'sigstore-keyless-cosign',
    signatureCount: signatures.length,
    error: null,
  };
}
