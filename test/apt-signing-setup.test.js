import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helper = path.join(root, 'scripts', 'configure-apt-signing.sh');

test('APT signing setup helper is valid shell and only provisions protected credentials', {
  skip: process.platform === 'win32',
}, () => {
  const syntax = spawnSync('bash', ['-n', helper], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr || 'APT signing helper failed bash -n.');

  const script = readFileSync(helper, 'utf8');
  assert.match(script, /gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0/);
  assert.match(script, /--armor --export-secret-keys "\$KEY_FINGERPRINT"[\s\\\n]*\| gh secret set FORGE_APT_SIGNING_PRIVATE_KEY/);
  assert.match(script, /gh secret set FORGE_APT_SIGNING_PASSPHRASE/);
  assert.match(script, /gh variable set FORGE_APT_SIGNING_KEY_ID/);
  assert.match(script, /gh variable set FORGE_APT_KEY_FINGERPRINT/);
  assert.doesNotMatch(script, /gh variable set FORGE_APT_REPOSITORY_ENABLED/);
  assert.doesNotMatch(script, /gh variable set FORGE_RELEASE_ENABLED/);
  assert.match(script, /deliberately did NOT enable/);
});
