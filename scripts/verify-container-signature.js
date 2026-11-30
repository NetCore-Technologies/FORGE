import { verifyContainerSignature } from '../src/container-signature.js';

function main() {
  const [reference, identity, ...extra] = process.argv.slice(2);
  if (!reference || !identity || extra.length) {
    throw new Error('Usage: node scripts/verify-container-signature.js IMAGE@SHA256_DIGEST GITHUB_WORKFLOW_IDENTITY');
  }
  const report = verifyContainerSignature({ reference, identity });
  if (!report.ok) {
    process.stderr.write('Container signature verification failed: ' + report.error + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('Verified ' + report.reference + ' with ' + report.signatureCount
    + ' Sigstore signature(s) from the pinned FORGE workflow identity.\n');
}

if (process.argv[1] && process.argv[1].endsWith('verify-container-signature.js')) {
  try {
    main();
  } catch (cause) {
    process.stderr.write('Container signature verification failed: '
      + String(cause?.message || cause) + '\n');
    process.exitCode = 1;
  }
}
