import { spawnSync } from 'node:child_process';
import { classifyReleaseChannel } from './verify-release-tag.js';

const DIGEST = /^sha256:[a-f0-9]{64}$/;
const IMAGE = /^ghcr\.io\/[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+$/;
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function validateInputs({ image, digest, releaseTag, channelTag, run }) {
  if (typeof image !== 'string' || !IMAGE.test(image)) {
    throw new TypeError('Image must be an untagged ghcr.io owner/repository name.');
  }
  if (typeof digest !== 'string' || !DIGEST.test(digest)) {
    throw new TypeError('Build output must be a lowercase sha256 digest.');
  }
  if (typeof releaseTag !== 'string' || !TAG.test(releaseTag)) {
    throw new TypeError('Release tag must be a safe OCI tag.');
  }
  const classification = classifyReleaseChannel(releaseTag);
  if (!classification.ok) throw new TypeError('Release tag must be a valid v-prefixed semantic version.');
  if (typeof channelTag !== 'string' || !TAG.test(channelTag)
    || channelTag !== classification.containerTag) {
    throw new TypeError('Channel tag does not match the verified release-tag classification.');
  }
  if (releaseTag === channelTag) throw new TypeError('Release and channel tags must be distinct.');
  if (typeof run !== 'function') throw new TypeError('Docker command runner must be a function.');
  return [releaseTag, channelTag];
}

function inspectDigest(run, reference, label) {
  const result = run('docker', ['buildx', 'imagetools', 'inspect', reference], {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (result?.error || result?.status !== 0) {
    const detail = result?.error?.message || (result?.stderr || result?.stdout || 'command failed').trim();
    throw new Error('Could not inspect ' + label + ': ' + detail);
  }
  const matches = [...(result.stdout || '').matchAll(/^Digest:\s*(sha256:[a-f0-9]{64})\s*$/gm)];
  if (matches.length !== 1) throw new Error('Registry inspection did not return exactly one SHA-256 digest for ' + label + '.');
  return matches[0][1];
}

export function promoteContainerDigest({
  image,
  digest,
  releaseTag,
  channelTag,
  run = spawnSync,
} = {}) {
  const tags = validateInputs({ image, digest, releaseTag, channelTag, run });
  const source = image + '@' + digest;
  const sourceDigest = inspectDigest(run, source, 'the immutable build digest');
  if (sourceDigest !== digest) {
    throw new Error('Registry source digest differs from the build action output; no aliases were promoted.');
  }

  const promoted = [];
  for (const tag of tags) {
    const target = image + ':' + tag;
    const created = run('docker', ['buildx', 'imagetools', 'create', '--tag', target, source], {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 60_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      shell: false,
    });
    if (created?.error || created?.status !== 0) {
      const detail = created?.error?.message || (created?.stderr || created?.stdout || 'command failed').trim();
      throw new Error('Could not promote immutable digest to ' + target + ': ' + detail);
    }
    const actual = inspectDigest(run, target, target);
    if (actual !== digest) {
      throw new Error('Promoted tag ' + target + ' resolves to ' + actual + ', not the requested immutable digest.');
    }
    promoted.push({ tag, reference: target, digest: actual });
  }
  return { ok: true, image, digest, source, promoted };
}

function main() {
  const [image, digest, releaseTag, channelTag, ...extra] = process.argv.slice(2);
  if (!image || !digest || !releaseTag || !channelTag || extra.length) {
    throw new Error('Usage: node scripts/promote-container-digest.js IMAGE SHA256_DIGEST RELEASE_TAG VERIFIED_CHANNEL_TAG');
  }
  const report = promoteContainerDigest({ image, digest, releaseTag, channelTag });
  process.stdout.write('Promoted ' + report.digest + ' to ' + report.promoted.length + ' verified OCI tag(s): '
    + report.promoted.map((item) => item.tag).join(', ') + '.\n');
}

if (process.argv[1] && process.argv[1].endsWith('promote-container-digest.js')) {
  try { main(); }
  catch (cause) {
    process.stderr.write('Container digest promotion failed: ' + cause.message + '\n');
    process.exitCode = 1;
  }
}
