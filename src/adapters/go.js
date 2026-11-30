import { existsSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';

export function isGoProject(projectRoot) {
  return existsSync(path.join(projectRoot, 'go.mod'));
}

export function createGoChecks(projectRoot, { profile = 'standard' } = {}) {
  if (!isGoProject(projectRoot)) return [];
  const tests = ['test'];
  if (profile === 'release') tests.push('-race');
  tests.push('./...');
  const steps = [makeVerificationStep('go', 'tests', 'go', tests)];
  if (profile !== 'quick') {
    steps.push(makeVerificationStep('go', 'vet', 'go', ['vet', './...']));
  }
  return steps;
}
