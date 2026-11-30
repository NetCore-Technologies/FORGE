import { existsSync } from 'node:fs';
import path from 'node:path';
import { makeVerificationStep } from './step.js';

const GRADLE_PROJECT_FILES = ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'];

export function isMavenProject(projectRoot) {
  return existsSync(path.join(projectRoot, 'pom.xml'));
}

export function isGradleProject(projectRoot) {
  return GRADLE_PROJECT_FILES.some((file) => existsSync(path.join(projectRoot, file)));
}

export function createJavaChecks(projectRoot, { platform = process.platform } = {}) {
  const steps = [];
  if (isMavenProject(projectRoot)) {
    const wrapper = platform === 'win32' ? 'mvnw.cmd' : 'mvnw';
    const wrapperPath = path.join(projectRoot, wrapper);
    const command = existsSync(wrapperPath) ? wrapperPath : 'mvn';
    steps.push(makeVerificationStep(
      'java',
      'maven',
      command,
      ['-B', 'verify'],
      { shell: platform === 'win32' && command.endsWith('.cmd') },
    ));
  }
  if (isGradleProject(projectRoot)) {
    const wrapper = platform === 'win32' ? 'gradlew.bat' : 'gradlew';
    const wrapperPath = path.join(projectRoot, wrapper);
    const command = existsSync(wrapperPath) ? wrapperPath : 'gradle';
    steps.push(makeVerificationStep(
      'java',
      'gradle',
      command,
      ['check'],
      { shell: platform === 'win32' && command.endsWith('.bat') },
    ));
  }
  return steps;
}
