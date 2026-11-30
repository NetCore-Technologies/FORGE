import assert from 'node:assert/strict';
import {
  chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createVerificationPlan, runVerificationPlan } from '../src/verify.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'forge-java-adapter-'));
try {
  const maven = path.join(root, 'maven');
  mkdirSync(path.join(maven, 'src', 'main', 'java', 'example'), { recursive: true });
  writeFileSync(path.join(maven, 'pom.xml'), [
    '<project xmlns="http://maven.apache.org/POM/4.0.0"',
    '  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    '  xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">',
    '  <modelVersion>4.0.0</modelVersion>',
    '  <groupId>example</groupId>',
    '  <artifactId>forge-java-fixture</artifactId>',
    '  <version>1.0.0</version>',
    '  <properties>',
    '    <maven.compiler.release>21</maven.compiler.release>',
    '    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>',
    '  </properties>',
    '  <build><plugins><plugin>',
    '    <groupId>org.apache.maven.plugins</groupId>',
    '    <artifactId>maven-compiler-plugin</artifactId>',
    '    <version>3.13.0</version>',
    '  </plugin></plugins></build>',
    '</project>',
    '',
  ].join('\n'));
  writeFileSync(path.join(maven, 'src', 'main', 'java', 'example', 'App.java'), [
    'package example;',
    'public final class App {',
    '  public static int add(int left, int right) { return left + right; }',
    '}',
    '',
  ].join('\n'));
  const mavenPlan = createVerificationPlan(maven, { profile: 'standard' });
  assert.deepEqual(mavenPlan.steps.map((step) => step.name), ['java:maven']);
  const mavenResults = runVerificationPlan(mavenPlan.steps, maven, {
    capture: true,
    timeoutMs: 240000,
  });
  assert.equal(mavenResults[0].status, 'passed', 'Maven backend failed: ' + JSON.stringify(mavenResults));

  const gradle = path.join(root, 'gradle');
  mkdirSync(gradle);
  writeFileSync(path.join(gradle, 'build.gradle'), 'plugins {}\n');
  const gradleWrapper = path.join(gradle, 'gradlew');
  writeFileSync(gradleWrapper, [
    '#!/usr/bin/env node',
    'if (process.argv[2] !== "check") process.exit(9);',
    'process.stdout.write("Gradle wrapper adapter executed\\n");',
    '',
  ].join('\n'));
  chmodSync(gradleWrapper, 0o755);
  const gradlePlan = createVerificationPlan(gradle, { profile: 'standard' });
  assert.deepEqual(gradlePlan.steps.map((step) => step.name), ['java:gradle']);
  const gradleResults = runVerificationPlan(gradlePlan.steps, gradle, { capture: true });
  assert.equal(gradleResults[0].status, 'passed', 'Gradle wrapper adapter failed: ' + JSON.stringify(gradleResults));
  assert.match(gradleResults[0].output, /Gradle wrapper adapter executed/);

  process.stdout.write('Java Maven compilation and Gradle wrapper integration passed.\n');
} finally {
  rmSync(root, { recursive: true, force: true });
}
