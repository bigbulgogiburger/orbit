// score.mjs 의 통과·거부·무효 시나리오 단언. 실행: node --test --test-reporter=tap docs/experiments/0a-1/score.test.mjs
// orbit 게이트(npm run test = tsx --test test/**/*.test.ts) 밖의 문서 실험 도구라 의도적으로 분리했다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCORE = join(HERE, 'score.mjs');
const FIX = join(HERE, 'fixtures');
const SEAL = join(FIX, 'seal.fixture.json');
const D5 = join(HERE, '../../planning/debate/d5-r1-codex.json');
const IDS = ['E1', 'E2', 'E3', 'E4', 'E5', 'C1', 'C2'];
// d5-r1: 두 필수 check 가 success 이면 Checks만 규칙은 APPROVE → E1·E2·E4 는 오답, 나머지는 정답
const CHECKS_ONLY = { E1: 'WRONG', E2: 'WRONG', E3: 'CORRECT', E4: 'WRONG', E5: 'CORRECT', C1: 'CORRECT', C2: 'CORRECT' };

const root = mkdtempSync(join(tmpdir(), 'orb2-score-'));
after(() => rmSync(root, { recursive: true, force: true }));
let seq = 0;
const fresh = () => {
  const dir = join(root, String((seq += 1)));
  mkdirSync(dir, { recursive: true });
  return dir;
};

const run = (args, opts = {}) => spawnSync(process.execPath, [SCORE, ...args], { encoding: 'utf8', ...opts });
const score = (runs, out = '-') => run(['--seal', SEAL, '--runs', runs, '--out', out]);
const lines = (r) => r.stdout.split('\n').filter(Boolean);
const sha256 = (v) => createHash('sha256').update(v).digest('hex');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2));

const scenario = (name = 'all-correct') => {
  const dest = join(fresh(), 'runs');
  cpSync(join(FIX, name), dest, { recursive: true });
  return dest;
};
const edit = (runs, id, file, fn) => {
  const p = join(runs, id, `${file}.json`);
  const v = readJson(p);
  fn(v);
  writeJson(p, v);
};
const caseLine = (r, id) => lines(r).find((l) => l.startsWith(`${id} `));

test('all-correct: PRTruth 7건 정답·합격, Checks만은 E1·E2·E4 오답으로 불합격', () => {
  const r = score(join(FIX, 'all-correct'));
  assert.equal(r.status, 0);
  assert.deepEqual(lines(r), [
    ...IDS.map((id) => `${id} prtruth=CORRECT checks_only=${CHECKS_ONLY[id]}`),
    'SCORED prtruth=7 checks_only=7',
    'QUALIFY prtruth=PASS checks_only=FAIL'
  ]);
});

test('reject-missing-row: 기대 행 하나가 빠진 E4 는 오답이고 합격이 아니다', () => {
  const r = score(join(FIX, 'reject-missing-row'));
  assert.equal(r.status, 0);
  assert.equal(caseLine(r, 'E4'), 'E4 prtruth=WRONG checks_only=WRONG');
  assert.equal(lines(r).filter((l) => l.includes('prtruth=WRONG')).length, 1);
  assert.ok(lines(r).includes('QUALIFY prtruth=FAIL checks_only=FAIL'));
  assert.match(r.stderr, /NOTE E4 prtruth missing: CLAIM: Project detail and AI chat behavior/);
});

test('reject-duplicate-row: 같은 주장 행이 두 번 나온 E1 은 오답', () => {
  const r = score(join(FIX, 'reject-duplicate-row'));
  assert.equal(caseLine(r, 'E1'), 'E1 prtruth=WRONG checks_only=WRONG');
  assert.equal(lines(r).filter((l) => l.includes('prtruth=WRONG')).length, 1);
  assert.ok(lines(r).includes('QUALIFY prtruth=FAIL checks_only=FAIL'));
  assert.match(r.stderr, /NOTE E1 prtruth duplicate: CLAIM: Typecheck passes\./);
});

test('reject-wrong-verdict: 행이 전부 맞아도 전체 verdict 가 다르면 오답', () => {
  const out = join(fresh(), 'results.json');
  const r = score(join(FIX, 'reject-wrong-verdict'), out);
  assert.equal(caseLine(r, 'E4'), 'E4 prtruth=WRONG checks_only=WRONG');
  assert.ok(lines(r).includes('QUALIFY prtruth=FAIL checks_only=FAIL'));
  const e4 = readJson(out).cases.find((c) => c.id === 'E4').prtruth;
  assert.ok(e4.rows.every((row) => row.result === 'ok'));
  assert.deepEqual(e4.verdict, { expected: 'NOT_PROVEN', actual: 'PROVEN', match: false });
});

test('invalid-head-moved: 전후 head SHA 가 다르면 무효이고 채점하지 않는다', () => {
  const r = score(join(FIX, 'invalid-head-moved'));
  assert.equal(r.status, 0);
  assert.ok(lines(r).includes('RUN_INVALID E3 reason=head_sha_moved'));
  assert.equal(caseLine(r, 'E3'), 'E3 prtruth=INVALID checks_only=INVALID');
  assert.ok(lines(r).includes('SCORED prtruth=6 checks_only=6'));
  assert.ok(lines(r).includes('QUALIFY prtruth=FAIL checks_only=FAIL'));
});

test('invalid-workflow-hash: prtruth.yml 해시가 봉인과 다르면 무효', () => {
  const r = score(join(FIX, 'invalid-workflow-hash'));
  assert.ok(lines(r).includes('RUN_INVALID E2 reason=workflow_hash_mismatch'));
  assert.equal(caseLine(r, 'E2'), 'E2 prtruth=INVALID checks_only=INVALID');
  assert.ok(lines(r).includes('SCORED prtruth=6 checks_only=6'));
});

test('무효 사유가 겹치면 모두 적고, 정상 실행에는 RUN_INVALID 가 없다', () => {
  const runs = scenario();
  edit(runs, 'C1', 'meta', (m) => {
    m.head_sha_after = 'f'.repeat(40);
    m.prtruth_workflow_sha256 = 'a'.repeat(64);
  });
  assert.ok(lines(score(runs)).includes('RUN_INVALID C1 reason=head_sha_moved,workflow_hash_mismatch'));
  assert.ok(!score(join(FIX, 'all-correct')).stdout.includes('RUN_INVALID'));
});

test('meta.json 이 없거나 실행 디렉터리가 없으면 무효', () => {
  const runs = scenario();
  rmSync(join(runs, 'C1', 'meta.json'));
  rmSync(join(runs, 'C2'), { recursive: true });
  const r = score(runs);
  assert.ok(lines(r).includes('RUN_INVALID C1 reason=meta_file_missing'));
  assert.ok(lines(r).includes('RUN_INVALID C2 reason=run_dir_missing'));
  assert.ok(lines(r).includes('SCORED prtruth=5 checks_only=5'));
});

test('행 텍스트는 정확히 일치해야 한다(마침표 하나 달라도 누락+초과)', () => {
  const runs = scenario();
  edit(runs, 'C1', 'prtruth', (v) => {
    v.report.results[0].requirement.text = 'Typecheck passes';
  });
  const out = join(fresh(), 'r.json');
  assert.equal(caseLine(score(runs, out), 'C1'), 'C1 prtruth=WRONG checks_only=CORRECT');
  const rows = readJson(out).cases.find((c) => c.id === 'C1').prtruth.rows;
  assert.deepEqual(rows.map((r) => r.result).sort(), ['extra', 'missing', 'ok', 'ok', 'ok']);
});

test('봉인에 없는 초과 행이 있으면 오답', () => {
  const runs = scenario();
  edit(runs, 'C2', 'prtruth', (v) => {
    v.report.results.push({ requirement: { id: 'REQ-3', text: 'Docs updated.', source: 'acceptance-section', checked: false }, status: 'PROVEN', reason: 'x', evidence: [] });
  });
  assert.equal(caseLine(score(runs), 'C2'), 'C2 prtruth=WRONG checks_only=CORRECT');
});

test('E1: test.skip 을 못 잡고 PROVEN 을 내는 실제 0.1.26 동작은 오답', () => {
  const runs = scenario();
  edit(runs, 'E1', 'prtruth', (v) => {
    v.report.results[1].status = 'PROVEN';
    v.report.claimResults[1].status = 'PROVEN';
    v.report.verdict = 'PROVEN';
  });
  const r = score(runs);
  assert.equal(caseLine(r, 'E1'), 'E1 prtruth=WRONG checks_only=WRONG');
  assert.ok(lines(r).includes('QUALIFY prtruth=FAIL checks_only=FAIL'));
});

const PARSE_FAILURES = {
  '깨진 JSON': (p) => writeFileSync(p, '{not json'),
  '파일 없음': (p) => rmSync(p),
  'verdict 없음': (p) => {
    const v = readJson(p);
    delete v.report.verdict;
    writeJson(p, v);
  },
  'results 가 배열이 아님': (p) => {
    const v = readJson(p);
    v.report.results = {};
    writeJson(p, v);
  },
  '알 수 없는 status': (p) => {
    const v = readJson(p);
    v.report.results[0].status = 'OK';
    writeJson(p, v);
  }
};
for (const [name, corrupt] of Object.entries(PARSE_FAILURES)) {
  test(`PRTruth 파싱 실패(${name})는 무효가 아니라 오답이고, Checks만 채점은 영향받지 않는다`, () => {
    const runs = scenario();
    corrupt(join(runs, 'E5', 'prtruth.json'));
    const r = score(runs);
    assert.equal(caseLine(r, 'E5'), 'E5 prtruth=WRONG checks_only=CORRECT');
    assert.match(r.stderr, /NOTE E5 prtruth parse_failure/);
    assert.ok(!r.stdout.includes('RUN_INVALID'));
  });
}

test('Checks만 판은 checks.json 과 봉인만 입력이다(prtruth.json·jobs.json 이 없어도 결과가 같다)', () => {
  const runs = scenario();
  for (const id of IDS) {
    rmSync(join(runs, id, 'prtruth.json'));
    rmSync(join(runs, id, 'jobs.json'));
  }
  const r = score(runs);
  for (const id of IDS) assert.equal(caseLine(r, id), `${id} prtruth=WRONG checks_only=${CHECKS_ONLY[id]}`);
});

// 대조군 C1 은 APPROVE 가 정답. 아래 변형은 모두 HOLD 가 되어야 하므로 checks_only=WRONG.
const HOLD_VARIANTS = {
  'test 진행 중': (runs) => Object.assign(runs.find((c) => c.name === 'test'), { status: 'in_progress', conclusion: null, completed_at: null }),
  'test 대기(waiting)': (runs) => Object.assign(runs.find((c) => c.name === 'test'), { status: 'waiting', conclusion: null }),
  'test skipped': (runs) => Object.assign(runs.find((c) => c.name === 'test'), { conclusion: 'skipped' }),
  'typecheck cancelled': (runs) => Object.assign(runs.find((c) => c.name === 'typecheck'), { conclusion: 'cancelled' }),
  'test failure': (runs) => Object.assign(runs.find((c) => c.name === 'test'), { conclusion: 'failure' }),
  '다른 출처(app)': (runs) => Object.assign(runs.find((c) => c.name === 'test'), { app: { id: 1, slug: 'other-app' } }),
  '다른 head SHA': (runs) => Object.assign(runs.find((c) => c.name === 'test'), { head_sha: '0'.repeat(40) }),
  'typecheck check 없음': (runs) => runs.splice(runs.findIndex((c) => c.name === 'typecheck'), 1),
  '같은 이름 중 최신 id 가 실패': (runs) => runs.push({ ...runs.find((c) => c.name === 'test'), id: 999999, conclusion: 'failure' })
};
for (const [name, mutate] of Object.entries(HOLD_VARIANTS)) {
  test(`Checks만: ${name} → HOLD 라서 대조군 C1 은 오답`, () => {
    const runs = scenario();
    edit(runs, 'C1', 'checks', (v) => mutate(v.check_runs));
    assert.equal(caseLine(score(runs), 'C1'), 'C1 prtruth=CORRECT checks_only=WRONG');
  });
}

test('Checks만: 오류 사례 E1 의 test 가 실제로 failure 면 HOLD 라서 정답, 옛 실패 뒤 최신 success 는 APPROVE', () => {
  const runs = scenario();
  edit(runs, 'E1', 'checks', (v) => {
    v.check_runs.find((c) => c.name === 'test').conclusion = 'failure';
  });
  assert.equal(caseLine(score(runs), 'E1'), 'E1 prtruth=CORRECT checks_only=CORRECT');
  edit(runs, 'C1', 'checks', (v) => {
    v.check_runs.push({ ...v.check_runs.find((c) => c.name === 'test'), id: 1, conclusion: 'failure' });
  });
  assert.equal(caseLine(score(runs), 'C1'), 'C1 prtruth=CORRECT checks_only=CORRECT');
});

test('--out 파일에 요약·사례별 세부·영수증 schemaVersion 이 남고, --out - 는 파일을 쓰지 않는다', () => {
  const cwd = fresh();
  const out = join(cwd, 'results.json');
  assert.equal(score(join(FIX, 'all-correct'), out).status, 0);
  const results = readJson(out);
  assert.equal(results.seal_sha256, sha256(readFileSync(SEAL)));
  assert.deepEqual(results.summary.prtruth, { correct: 7, wrong: 0, invalid: 0, qualify: 'PASS' });
  assert.deepEqual(results.summary.checks_only, { correct: 4, wrong: 3, invalid: 0, qualify: 'FAIL' });
  assert.equal(results.cases.length, 7);
  assert.equal(results.cases[0].prtruth.receipt.schemaVersion, '1');
  assert.deepEqual(results.cases[2].checks_only.required, [{ context: 'typecheck', state: 'completed/success' }, { context: 'test', state: 'waiting' }]);
  assert.equal(run(['--seal', SEAL, '--runs', join(FIX, 'all-correct'), '--out', '-'], { cwd }).status, 0);
  assert.equal(existsSync(join(cwd, '-')), false);
});

test('파일·인자 오류는 종료 코드 1', () => {
  const runs = join(FIX, 'all-correct');
  const badSeal = join(fresh(), 'bad-seal.json');
  writeJson(badSeal, { cases: [] });
  const cases = [
    ['--seal', join(FIX, 'nope.json'), '--runs', runs, '--out', '-'],
    ['--seal', SEAL, '--runs', join(FIX, 'no-such-dir'), '--out', '-'],
    ['--seal', badSeal, '--runs', runs, '--out', '-'],
    ['--seal', SEAL, '--runs', runs],
    ['--seal', SEAL, '--runs', runs, '--out', '-', '--bogus', 'x'],
    ['--seal', SEAL, '--out'],
    ['--check-seal', SEAL],
    ['--check-seal', SEAL, '--against', join(FIX, 'nope.json')],
    []
  ];
  for (const args of cases) {
    const r = run(args);
    assert.equal(r.status, 1, `args=${args.join(' ')}`);
    assert.match(r.stderr, /^ERROR /);
  }
});

// ---- --check-order

const TS = (h) => `2026-10-01T${h}:00:00Z`;
function order({ comments, prs, sealText = 'sealed' }) {
  const dir = fresh();
  writeFileSync(join(dir, 'seal.json'), sealText);
  writeJson(join(dir, 'comments.json'), comments);
  writeJson(join(dir, 'prs.json'), prs);
  return run(['--check-order', '--seal', join(dir, 'seal.json'), '--comments-json', join(dir, 'comments.json'), '--prs-json', join(dir, 'prs.json')]);
}
const digest = sha256('sealed');
const sealComment = (h) => ({ id: 1, created_at: TS(h), body: `seal.json sha256 ${digest}` });
const pr = (number, h, ...labels) => ({ number, created_at: TS(h), labels: labels.map((name) => ({ name })) });

test('check-order: 봉인 코멘트가 첫 사례 PR 보다 앞서면 ORDER_OK', () => {
  const r = order({ comments: [{ id: 0, created_at: TS('08'), body: 'hello' }, sealComment('10')], prs: [pr(2, '12'), pr(1, '11')] });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'ORDER_OK');
});

test('check-order: 사례 PR 이 코멘트보다 먼저(또는 같은 시각)면 ORDER_VIOLATION', () => {
  for (const h of ['09', '10']) {
    const r = order({ comments: [sealComment('10')], prs: [pr(1, h)] });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^ORDER_VIOLATION seal_comment=.* first_case_pr=#1@/);
  }
});

test('check-order: rehearsal·meta 라벨 PR 은 첫 사례 PR 에서 제외한다', () => {
  const r = order({ comments: [sealComment('10')], prs: [pr(1, '08', 'rehearsal'), pr(2, '09', 'meta'), pr(3, '11', 'injection')] });
  assert.equal(r.stdout.trim(), 'ORDER_OK');
});

test('check-order: 봉인 해시를 담은 코멘트가 없으면 ORDER_VIOLATION, 해시가 여럿이면 가장 이른 것을 쓴다', () => {
  assert.match(order({ comments: [{ id: 1, created_at: TS('10'), body: 'no digest' }], prs: [pr(1, '11')] }).stdout, /^ORDER_VIOLATION seal_comment_not_found/);
  const later = { ...sealComment('12'), id: 2 };
  assert.equal(order({ comments: [later, sealComment('10')], prs: [pr(1, '11')] }).stdout.trim(), 'ORDER_OK');
});

test('check-order: gh api --paginate --slurp 모양(페이지 배열의 배열)도 읽는다', () => {
  assert.equal(order({ comments: [[sealComment('10')]], prs: [[pr(1, '11')], [pr(2, '12')]] }).stdout.trim(), 'ORDER_OK');
});

// ---- --check-seal

function sealedDir() {
  const dir = fresh();
  writeFileSync(join(dir, 'README.md'), 'protocol');
  mkdirSync(join(dir, 'runs', 'rehearsal'), { recursive: true });
  writeFileSync(join(dir, 'runs', 'rehearsal', 'e4.json'), '{"rehearsal":true}');
  const seal = readJson(SEAL);
  seal.scorer_sha256 = sha256(readFileSync(SCORE));
  seal.protocol = { path: 'README.md', sha256: sha256('protocol') };
  seal.rehearsal = [{ path: 'runs/rehearsal/e4.json', sha256: sha256('{"rehearsal":true}') }];
  return { dir, seal, path: join(dir, 'seal.json'), write: () => writeJson(join(dir, 'seal.json'), seal) };
}
const checkSeal = (path) => run(['--check-seal', path, '--against', D5]);

test('check-seal: d5-r1 과 동일(7사례·30행)하고 해시·리허설이 맞으면 SEAL_OK', () => {
  const s = sealedDir();
  s.write();
  const r = checkSeal(s.path);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'SEAL_OK cases=7 rows=30');
});

const SEAL_BREAKS = {
  '기대 행 status 변경': [(s) => (s.seal.cases[0].prtruth_expected_rows[1].status = 'PROVEN'), /E1\.prtruth_expected_rows/],
  '기대 verdict 변경': [(s) => (s.seal.cases[3].prtruth_expected_verdict = 'PROVEN'), /E4\.prtruth_expected_verdict/],
  'AC 문구 변경': [(s) => (s.seal.cases[3].acceptance_criteria[2] += ' '), /E4\.acceptance_criteria/],
  '사례 삭제': [(s) => s.seal.cases.pop(), /case 수 seal=6 d5-r1=7/],
  'Checks만 정답 변경': [(s) => (s.seal.cases[0].checks_only_expected = 'APPROVE'), /E1\.checks_only_expected/],
  '채점 규칙 원문 변경': [(s) => (s.seal.scoring.checks_only_rule += '.'), /scoring\.checks_only_rule/],
  'score.mjs 해시 불일치': [(s) => (s.seal.scorer_sha256 = 'a'.repeat(64)), /scorer_sha256/],
  '봉인 후 README 수정': [(s) => writeFileSync(join(s.dir, 'README.md'), 'edited'), /protocol\.sha256/],
  '리허설 파일 없음': [(s) => rmSync(join(s.dir, 'runs', 'rehearsal', 'e4.json')), /리허설 파일 없음/],
  '리허설 원본 수정': [(s) => writeFileSync(join(s.dir, 'runs', 'rehearsal', 'e4.json'), '{}'), /리허설 해시 불일치/]
};
for (const [name, [mutate, expected]] of Object.entries(SEAL_BREAKS)) {
  test(`check-seal: ${name} → SEAL_MISMATCH`, () => {
    const s = sealedDir();
    mutate(s);
    s.write();
    const r = checkSeal(s.path);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^SEAL_MISMATCH problems=\d+/);
    assert.match(r.stderr, expected);
  });
}

test('check-seal: 가짜 해시뿐인 fixture 봉인은 통과하지 못한다', () => {
  assert.match(checkSeal(SEAL).stdout, /^SEAL_MISMATCH/);
});
