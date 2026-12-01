import { createPythonChecks } from './python.js';
import { createGoChecks } from './go.js';
import { createRustChecks } from './rust.js';
import { createJavaChecks } from './java.js';
import { createNodeChecks } from './node.js';

const ADAPTERS = Object.freeze([
  Object.freeze({
    id: 'python',
    name: 'Python',
    manifests: Object.freeze(['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'ruff.toml', '.ruff.toml', 'mypy.ini', '.mypy.ini', 'pyrightconfig.json', '.pylintrc', 'pylintrc']),
    checks: Object.freeze(['syntax', 'tests', 'unittest', 'ruff', 'mypy', 'pyright', 'pylint']),
    createChecks: createPythonChecks,
  }),
  Object.freeze({
    id: 'go',
    name: 'Go',
    manifests: Object.freeze(['go.mod']),
    checks: Object.freeze(['tests', 'vet']),
    createChecks: createGoChecks,
  }),
  Object.freeze({
    id: 'rust',
    name: 'Rust',
    manifests: Object.freeze(['Cargo.toml']),
    checks: Object.freeze(['tests', 'format', 'clippy']),
    createChecks: createRustChecks,
  }),
  Object.freeze({
    id: 'java',
    name: 'Java',
    manifests: Object.freeze(['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']),
    checks: Object.freeze(['maven', 'gradle']),
    createChecks: createJavaChecks,
  }),
  Object.freeze({
    id: 'node',
    name: 'Node.js',
    manifests: Object.freeze(['package.json', 'biome.json', 'biome.jsonc', 'playwright.config.ts', 'cypress.config.ts']),
    checks: Object.freeze(['test', 'eslint', 'prettier', 'biome', 'vitest', 'jest', 'playwright', 'cypress']),
    createChecks: createNodeChecks,
  }),
]);

export function listVerificationBackends() {
  return ADAPTERS.map(({ id, name, manifests, checks }) => ({
    id,
    name,
    manifests: [...manifests],
    checks: [...checks],
  }));
}

export function createLanguageVerificationChecks(projectRoot, {
  profile = 'standard',
  platform = process.platform,
  pythonCommand,
  spawn,
} = {}) {
  return ADAPTERS.flatMap((adapter) => adapter.createChecks(projectRoot, {
    profile,
    platform,
    pythonCommand,
    ...(spawn ? { spawn } : {}),
  }));
}
