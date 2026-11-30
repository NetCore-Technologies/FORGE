import { DEFAULT_REQUIRED_PLATFORMS, verifyContainerManifest } from '../src/container-manifest.js';

function main() {
  const [reference, option, value, ...extra] = process.argv.slice(2);
  if (!reference || extra.length || (option !== undefined && (option !== '--platforms' || !value))) {
    throw new Error('Usage: node scripts/verify-container-manifest.js IMAGE@SHA256_DIGEST [--platforms os/arch,os/arch]');
  }
  const requiredPlatforms = option === undefined ? DEFAULT_REQUIRED_PLATFORMS : value.split(',');
  const report = verifyContainerManifest({ reference, requiredPlatforms });
  if (!report.ok) {
    process.stderr.write('Container manifest verification failed: ' + report.error + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('Verified ' + report.reference + ' exposes '
    + report.verifiedPlatforms.join(', ') + ' (' + report.attestationManifests
    + ' Buildx attestation manifest(s)).\n');
}

if (process.argv[1] && process.argv[1].endsWith('verify-container-manifest.js')) {
  try {
    main();
  } catch (cause) {
    process.stderr.write('Container manifest verification failed: '
      + String(cause?.message || cause) + '\n');
    process.exitCode = 1;
  }
}
