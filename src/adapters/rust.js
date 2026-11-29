import { existsSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';

export function isRustProject(projectRoot) {
  return existsSync(path.join(projectRoot, 'Cargo.toml'));
}

export function createRustChecks(projectRoot, { profile = 'standard' } = {}) {
  if (!isRustProject(projectRoot)) return [];
  const steps = [
    makeVerificationStep('rust', 'tests', 'cargo', ['test', '--all-targets']),
  ];
  if (profile !== 'quick') {
    steps.push(makeVerificationStep('rust', 'format', 'cargo', ['fmt', '--all', '--', '--check']));
  }
  if (profile === 'release') {
    steps.push(makeVerificationStep('rust', 'clippy', 'cargo', [
      'clippy', '--all-targets', '--', '-D', 'warnings',
    ]));
  }
  return steps;
}
