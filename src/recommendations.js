import { inferExecutionPlan, listExecutionTraces, createDeploymentPlan } from './engine/index.js';

function recommendation(id, priority, title, reason, route, actionLabel) {
  return { id, priority, title, reason, route, actionLabel, automaticAction: false };
}

export function buildTaskRecommendations({ plan, traces = [], deployment } = {}) {
  const recommendations = [];
  const checks = Array.isArray(plan?.checks) ? plan.checks : [];
  const latest = Array.isArray(traces) ? traces[0] || null : null;

  if (checks.length === 0) {
    recommendations.push(recommendation(
      'discover-checks', 'high', 'Discover project verification checks',
      'FORGE did not find a supported check in the current workspace. Review the project manifests and add a native test or lint command before attempting execution.',
      '/readiness', 'REVIEW PROJECT READINESS'
    ));
  } else if (!latest) {
    recommendations.push(recommendation(
      'first-verification', 'high', 'Run the first verification',
      checks.length + ' check(s) are available, but no execution trace exists yet. Review the inferred commands before starting the first run.',
      '/planner', 'REVIEW VERIFICATION PLAN'
    ));
  } else if (!['passed', 'completed'].includes(latest.status)) {
    recommendations.push(recommendation(
      'review-latest-failure', 'urgent', 'Investigate the latest execution',
      'The latest recorded trace is ' + latest.status + '. Inspect its events and failed steps before changing the verification profile or retrying.',
      '/traces', 'OPEN TRACE EXPLORER'
    ));
  } else if (Number.isFinite(latest.score) && latest.score < 100) {
    recommendations.push(recommendation(
      'improve-quality-score', 'high', 'Review remaining verification findings',
      'The latest execution passed but its quality score is ' + latest.score + '/100. Inspect warnings and skipped checks before considering a release candidate.',
      '/traces', 'REVIEW EXECUTION EVIDENCE'
    ));
  } else if (traces.length === 1) {
    recommendations.push(recommendation(
      'establish-trend', 'normal', 'Establish a second verification baseline',
      'One successful trace is recorded. A later run gives FORGE a meaningful comparison point for regressions and duration changes.',
      '/planner', 'PREPARE NEXT VERIFICATION'
    ));
  } else {
    recommendations.push(recommendation(
      'compare-traces', 'normal', 'Compare recent execution traces',
      'Multiple traces are available. Compare the latest run against a known-good baseline to inspect regressions and quality-score changes.',
      '/traces', 'COMPARE EXECUTION TRACES'
    ));
  }

  const blocked = Array.isArray(deployment?.checks)
    ? deployment.checks.filter((item) => item && (item.status === 'blocked' || (item.id === 'apt-key' && item.status === 'pending')))
    : [];
  for (const item of blocked) {
    if (recommendations.length >= 5) break;
    if (item.id === 'apt-key') {
      recommendations.push(recommendation(
        'apt-signing-credentials', 'normal', 'Keep public APT activation gated',
        'The signed repository is not publicly active. Protected signing credentials and a successful signed Pages deployment must be verified before activation; do not configure clients against an inactive repository.',
        '/installations', 'REVIEW INSTALLATION STATUS'
      ));
    } else if (item.id === 'git') {
      recommendations.push(recommendation(
        'review-worktree', 'high', 'Review the Git worktree',
        item.detail || 'Review and commit local changes before preparing a release candidate.',
        '/readiness', 'REVIEW SOURCE CONTROL'
      ));
    } else if (item.id === 'verification') {
      if (recommendations.every((entry) => entry.id !== 'first-verification' && entry.id !== 'review-latest-failure')) {
        recommendations.push(recommendation(
          'release-verification', 'high', 'Pass the engine quality gate',
          item.detail || 'Run and pass a full verification before preparing a release candidate.',
          '/planner', 'REVIEW VERIFICATION PLAN'
        ));
      }
    } else if (item.id === 'manifest' || item.id === 'runtime') {
      recommendations.push(recommendation(
        'release-manifest', 'normal', 'Review package release metadata',
        item.detail || 'Review the package version, runtime range and executable entry point.',
        '/readiness', 'OPEN PROJECT READINESS'
      ));
    } else if (item.id === 'apt-pipeline') {
      recommendations.push(recommendation(
        'apt-pipeline', 'normal', 'Review the signed APT deployment pipeline',
        item.detail || 'Verify the protected Pages workflow and repository-signing pipeline.',
        '/installations', 'REVIEW INSTALLATION STATUS'
      ));
    }
  }

  const order = { urgent: 0, high: 1, normal: 2, low: 3 };
  recommendations.sort((left, right) => order[left.priority] - order[right.priority]);
  return {
    source: 'deterministic-local-signals',
    generatedAt: new Date().toISOString(),
    total: recommendations.length,
    recommendations: recommendations.slice(0, 5),
  };
}

export function createTaskRecommendations(projectRoot) {
  let plan = null;
  let traces = [];
  let deployment = null;
  try { plan = inferExecutionPlan(projectRoot, { profile: 'standard' }); } catch { /* surfaced as a discovery recommendation */ }
  try { traces = listExecutionTraces(projectRoot, 20); } catch { /* no trace directory yet */ }
  try { deployment = createDeploymentPlan(projectRoot); } catch { /* report the actions supported by the available signals */ }
  return buildTaskRecommendations({ plan, traces, deployment });
}
