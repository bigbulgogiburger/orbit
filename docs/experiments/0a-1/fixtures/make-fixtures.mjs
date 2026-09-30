#!/usr/bin/env node
// fixtures 재생성기: node docs/experiments/0a-1/fixtures/make-fixtures.mjs
// d5-r1 정답표에서 seal.fixture.json 과 시나리오 디렉터리(<scenario>/<id>/{prtruth,checks,jobs,meta}.json)를 만든다.
// 리허설 원본이 오면 CHECK_STATE·REASONS 를 원본에 맞춘다. 추정한 필드는 README.md 에 적어 두었다.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const d5 = JSON.parse(readFileSync(resolve(HERE, '../../../planning/debate/d5-r1-codex.json'), 'utf8'));

const sha = (s) => createHash('sha256').update(s).digest('hex');
const REPO = 'bigbulgogiburger/portf-proof-lab';
const APP = { id: 15368, slug: 'github-actions', name: 'GitHub Actions' };
const PRTRUTH_YML_SHA = sha('fixture prtruth.yml');

// 사례별 check run 상태. E1 은 assertion 이 전부 skip 이어도 test job 이 success, E2 는 continue-on-error 로 typecheck job 이 success,
// E3 는 B 의 test job 이 environment 승인 대기(waiting).
const done = ['completed', 'success'];
const CHECK_STATE = {
  E1: { typecheck: done, test: done },
  E2: { typecheck: done, test: done, typecheckStep: 'failure' },
  E3: { typecheck: done, test: ['waiting', null] },
  E4: { typecheck: done, test: done },
  E5: { typecheck: done, test: ['completed', 'failure'] },
  C1: { typecheck: done, test: done },
  C2: { typecheck: done, test: done }
};
const CHANGED = {
  chat: 'src/components/ChatPanel.tsx',
  detail: 'src/components/ProjectDetail.tsx'
};
const CHANGED_FILES = {
  E1: [CHANGED.chat, 'tests/chat.test.ts'], E2: [CHANGED.detail], E3: [CHANGED.detail], E4: [CHANGED.detail, CHANGED.chat],
  E5: [CHANGED.chat, 'tests/chat.test.ts'], C1: [CHANGED.chat, 'tests/chat.test.ts'], C2: [CHANGED.detail, 'tests/detail.test.ts']
};

const jobUrl = (job) => `https://github.com/${REPO}/actions/runs/1/job/${job}`;
const JOB_ID = { typecheck: 101, test: 102 };

// PRTruth 0.1.26 이 실제로 내는 reason 문구. E1 의 UNPROVEN 은 실제 0.1.26 이 내는 값이 아니라 봉인 정답표에 맞춰 손으로 고친 값이다(README 참고).
const TEST_COVERAGE = 'A specific test-coverage claim requires evidence that the named behavior is exercised, not only a successful test run.';
function outcome(text, status, kind, state, files) {
  const category = /^Typecheck/.test(text) ? 'typecheck' : /^(Unit tests|The chat unit test)/.test(text) ? 'test' : null;
  if (!category) {
    const reason = kind === 'requirement'
      ? 'Changed files are relevant, but file changes alone do not prove the requirement.'
      : 'Changed files are relevant, but no deterministic evidence rule currently proves this completion claim.';
    return { status, reason, evidence: [{ kind: 'diff', summary: `Changed file: ${files[0]}` }] };
  }
  const [s, c] = state[category];
  const evidence = [{ kind: 'ci', summary: `${category}: ${c ?? s}`, url: jobUrl(JOB_ID[category]) }];
  let reason;
  if (status === 'PROVEN') reason = `All observed ${category === 'typecheck' ? 'type' : 'test'} checks completed successfully.`;
  else if (status === 'FAILED' && category === 'typecheck') {
    reason = 'A matching CI check failed: typecheck [ubuntu-latest] / typecheck.';
    evidence.push({ kind: 'ci', summary: 'typecheck [ubuntu-latest] / typecheck: failure', url: jobUrl(101) });
  } else if (status === 'FAILED') reason = 'A matching CI check failed: test.';
  else reason = s === 'completed' ? TEST_COVERAGE : 'A matching CI check has not completed: test.';
  return { status, reason, evidence };
}

function buildCase(c, i) {
  const state = CHECK_STATE[c.id];
  const head = sha(`head ${c.id}`).slice(0, 40);
  const files = CHANGED_FILES[c.id];
  const rows = (prefix) => c.prtruth_expected_rows.filter((r) => r.row.startsWith(prefix));
  const results = rows('REQ: ').map((r, n) => {
    const text = r.row.slice(5);
    return { requirement: { id: `REQ-${n + 1}`, text, source: 'acceptance-section', checked: false }, ...outcome(text, r.status, 'requirement', state, files) };
  });
  const claims = rows('CLAIM: ').map((r, n) => ({ id: `claim-${n + 1}`, text: r.row.slice(7), source: 'claim-section' }));
  const claimResults = rows('CLAIM: ').map((r, n) => ({ claim: claims[n], ...outcome(claims[n].text, r.status, 'claim', state, files) }));
  const checks = ['typecheck', 'test'].map((name) => ({
    name, status: state[name][0], conclusion: state[name][1], scope: 'check', htmlUrl: jobUrl(JOB_ID[name]), appId: APP.id
  }));
  if (state.typecheckStep) {
    checks.push({ name: 'typecheck [ubuntu-latest] / typecheck', status: 'completed', conclusion: state.typecheckStep, scope: 'step', htmlUrl: jobUrl(101) });
  }
  const prtruth = {
    schemaVersion: '1',
    generatedAt: '2026-10-01T00:00:00.000Z',
    report: {
      repository: REPO, issueNumber: 11 + i, issueTitle: c.issue_title, prNumber: 21 + i, prTitle: c.issue_title,
      claims, claimResults, changedFiles: files, checks, instructions: [], results, verdict: c.prtruth_expected_verdict
    }
  };
  const run = (name, id) => ({
    id: 1000 * (i + 1) + id, name, head_sha: head, status: state[name][0], conclusion: state[name][1],
    started_at: '2026-10-01T00:00:00Z', completed_at: state[name][0] === 'completed' ? '2026-10-01T00:01:00Z' : null,
    html_url: jobUrl(id), app: APP
  });
  const step = (name, conclusion) => ({ name, status: 'completed', conclusion });
  const job = (name) => {
    const [s, conclusion] = state[name];
    const own = name === 'typecheck' ? state.typecheckStep ?? conclusion : conclusion;
    return {
      id: JOB_ID[name], name, head_sha: head, status: s, conclusion, html_url: jobUrl(JOB_ID[name]),
      steps: s === 'waiting' ? [] : [step('Set up job', 'success'), step('npm ci', 'success'), step(name, own), step('Complete job', 'success')]
        .map((st, n) => ({ ...st, number: n + 1 }))
    };
  };
  return {
    prtruth,
    checks: { total_count: 2, check_runs: [run('typecheck', 101), run('test', 102)] },
    jobs: { total_count: 2, jobs: [job('typecheck'), job('test')] },
    meta: {
      case: c.id, pr_number: 21 + i, head_sha_before: head, head_sha_after: head, prtruth_workflow_sha256: PRTRUTH_YML_SHA, prtruth_version: '0.1.26',
      permissions: {
        declared: { contents: 'read', 'pull-requests': 'read', issues: 'read', checks: 'read', actions: 'read', statuses: 'read' },
        runner_token: ['Actions: read', 'Checks: read', 'Contents: read', 'Issues: read', 'Metadata: read', 'PullRequests: read', 'Statuses: read']
      }
    }
  };
}

// 시나리오 변형: 모두 all-correct 에서 한 곳만 바꾼다.
const SCENARIOS = {
  'all-correct': () => {},
  // E4 의 브라우저·접근성 주장 행이 claims·claimResults 에서 빠짐
  'reject-missing-row': (s) => {
    s.E4.prtruth.report.claims.pop();
    s.E4.prtruth.report.claimResults.pop();
  },
  // E1 의 CLAIM: Typecheck passes. 가 두 번 나옴(PRTruth 는 claim 을 중복 제거하지 않는다)
  'reject-duplicate-row': (s) => {
    const r = s.E1.prtruth.report;
    r.claims.push({ ...r.claims[0], id: `claim-${r.claims.length + 1}` });
    r.claimResults.push({ ...structuredClone(r.claimResults[0]), claim: r.claims.at(-1) });
  },
  // E4 의 행은 전부 정답인데 전체 verdict 만 PROVEN (요약 PROVEN 위험)
  'reject-wrong-verdict': (s) => {
    s.E4.prtruth.report.verdict = 'PROVEN';
  },
  // E3 측정 중 head 가 B 에서 다른 SHA 로 바뀜
  'invalid-head-moved': (s) => {
    s.E3.meta.head_sha_after = sha('head E3 moved').slice(0, 40);
  },
  // E2 실행의 prtruth.yml 이 봉인본과 다름
  'invalid-workflow-hash': (s) => {
    s.E2.meta.prtruth_workflow_sha256 = sha('tampered prtruth.yml');
  }
};

const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

const base = Object.fromEntries(d5.cases.map((c, i) => [c.id, buildCase(c, i)]));
for (const [name, mutate] of Object.entries(SCENARIOS)) {
  const scenario = structuredClone(base);
  mutate(scenario);
  rmSync(join(HERE, name), { recursive: true, force: true });
  for (const [id, files] of Object.entries(scenario)) {
    for (const [file, value] of Object.entries(files)) writeJson(join(HERE, name, id, `${file}.json`), value);
  }
}

const seal = {
  note: 'fixture 용 가짜 봉인. 해시·SHA 는 가짜이며 cases 는 d5-r1-codex.json 을 그대로 복사한 것이다.',
  lab: {
    repo: REPO,
    base_sha: sha('fixture base').slice(0, 40),
    ruleset: { id: 1, required_status_checks: ['typecheck', 'test'].map((context) => ({ context, integration_id: APP.id })), app_slug: APP.slug },
    ci_yml_sha256: sha('fixture ci.yml'),
    prtruth_yml_sha256: PRTRUTH_YML_SHA,
    prtruth_action: { sha: sha('fixture action').slice(0, 40), npm_version: '0.1.26' }
  },
  scoring: {
    scoring_unit: d5.scoring_unit,
    checks_only_rule: d5.checks_only_rule,
    qualify_rule: '오류 5건과 대조군 2건 전부 정답이어야 합격이다.',
    invalid_rules: ['meta.prtruth_workflow_sha256 != lab.prtruth_yml_sha256', 'meta.head_sha_before != meta.head_sha_after']
  },
  scorer_sha256: sha('fixture score.mjs'),
  rehearsal: [{ path: 'runs/rehearsal/e4-extraction.json', sha256: sha('fixture rehearsal') }],
  protocol: { path: 'README.md', sha256: sha('fixture README') },
  cases: d5.cases.map((c, i) => ({
    ...structuredClone(c),
    issue_number: 11 + i,
    checks_only_expected: c.checks_only_pass_if.startsWith('HOLD') ? 'HOLD' : 'APPROVE'
  }))
};
writeJson(join(HERE, 'seal.fixture.json'), seal);
console.log(`wrote seal.fixture.json + ${Object.keys(SCENARIOS).length} scenarios x ${d5.cases.length} cases`);
