#!/usr/bin/env node
// ORB-2 [0a-1] 채점기 (PRTruth 대 Checks만). Node 22 표준 라이브러리만 쓴다.
// 채점 규칙의 원천은 seal.json(= d5-r1-codex.json cases 복사)이고, 여기서 규칙을 새로 정하지 않는다.
//
//   --check-seal <seal> --against <d5-r1>          봉인이 d5-r1 정답표·해시와 맞는지 → SEAL_OK / SEAL_MISMATCH
//   --seal <seal> --runs <dir> --out <json|->      7사례 채점 (--out - 이면 results.json 을 쓰지 않는다)
//   --check-order [--seal <seal>]                  봉인 코멘트가 첫 사례 PR 보다 먼저인지 → ORDER_OK / ORDER_VIOLATION
//        [--comments-json <file>] [--prs-json <file>]   gh api 응답 대신 파일을 읽는다(시험용)
//
// 종료 코드: 채점·검사를 끝까지 하면 0(FAIL·MISMATCH·VIOLATION 이어도), 파일·인자 오류만 1.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const ORBIT_REPO = 'bigbulgogiburger/orbit';
const ORBIT_ISSUE = 2;
const LAB_REPO = 'bigbulgogiburger/portf-proof-lab';
const EXCLUDED_LABELS = ['rehearsal', 'meta'];
const STATUSES = ['PROVEN', 'FAILED', 'UNPROVEN'];
const VERDICTS = ['PROVEN', 'FAILED', 'NOT_PROVEN'];
const DECISIONS = ['APPROVE', 'HOLD'];
const VALUE_FLAGS = ['check-seal', 'against', 'seal', 'runs', 'out', 'comments-json', 'prs-json'];

class InputError extends Error {}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const isHex64 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v);

function tryReadJson(path) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, '')) };
  } catch (e) {
    return { ok: false, error: e.code === 'ENOENT' ? 'file_missing' : `unreadable (${e.message})` };
  }
}

function readJson(path, label) {
  const r = tryReadJson(path);
  if (!r.ok) throw new InputError(`${label}: ${r.error}: ${path}`);
  return r.value;
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check-order') {
      flags['check-order'] = true;
      continue;
    }
    const name = a.startsWith('--') ? a.slice(2) : null;
    if (!name || !VALUE_FLAGS.includes(name)) throw new InputError(`알 수 없는 인자: ${a}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new InputError(`--${name} 에 값이 없다`);
    flags[name] = value;
    i += 1;
  }
  return flags;
}

function parseRow(row) {
  const m = /^(REQ|CLAIM): ([\s\S]*)$/.exec(row);
  return { kind: m[1], text: m[2] };
}

// ---------------------------------------------------------------- --check-seal

// d5-r1 의 checks_only_pass_if 는 "HOLD일 때만 정답…" / "APPROVE일 때만 정답…" 으로 시작한다.
function checksOnlyFromD5(passIf) {
  return DECISIONS.find((d) => passIf.startsWith(d));
}

function checkSeal(sealPath, d5Path) {
  const seal = readJson(sealPath, 'seal');
  const d5 = readJson(d5Path, 'd5-r1');
  if (!Array.isArray(d5.cases)) throw new InputError(`d5-r1 에 cases[] 가 없다: ${d5Path}`);
  const sealDir = dirname(resolve(sealPath));
  const problems = [];

  if (!Array.isArray(seal.cases)) {
    problems.push('seal.cases[] 없음');
  } else {
    if (seal.cases.length !== d5.cases.length) problems.push(`case 수 seal=${seal.cases.length} d5-r1=${d5.cases.length}`);
    d5.cases.forEach((d5Case, i) => {
      const sc = seal.cases[i];
      if (!sc || sc.id !== d5Case.id) {
        problems.push(`cases[${i}] id seal=${sc?.id} d5-r1=${d5Case.id}`);
        return;
      }
      for (const [key, value] of Object.entries(d5Case)) {
        if (!isDeepStrictEqual(sc[key], value)) problems.push(`${d5Case.id}.${key} 가 d5-r1 과 다르다`);
      }
      if (sc.checks_only_expected !== checksOnlyFromD5(d5Case.checks_only_pass_if)) {
        problems.push(`${d5Case.id}.checks_only_expected=${sc.checks_only_expected} (d5-r1 checks_only_pass_if 와 다르다)`);
      }
      if (!Number.isInteger(sc.issue_number) || sc.issue_number <= 0) problems.push(`${d5Case.id}.issue_number 가 양의 정수가 아니다`);
    });
  }

  for (const key of ['scoring_unit', 'checks_only_rule']) {
    if (seal.scoring?.[key] !== d5[key]) problems.push(`scoring.${key} 가 d5-r1 원문과 다르다`);
  }
  for (const key of ['ci_yml_sha256', 'prtruth_yml_sha256']) {
    if (!isHex64(seal.lab?.[key])) problems.push(`lab.${key} 가 sha256 이 아니다`);
  }
  if (seal.scorer_sha256 !== sha256(readFileSync(SELF))) problems.push('scorer_sha256 이 score.mjs 실제 해시와 다르다');

  const protocolPath = join(sealDir, seal.protocol?.path ?? 'README.md');
  if (!existsSync(protocolPath)) problems.push(`프로토콜 파일 없음: ${protocolPath}`);
  else if (seal.protocol?.sha256 !== sha256(readFileSync(protocolPath))) problems.push('protocol.sha256 이 README 실제 해시와 다르다');

  if (!Array.isArray(seal.rehearsal) || seal.rehearsal.length === 0) {
    problems.push('rehearsal[] 가 비어 있다');
  } else {
    for (const item of seal.rehearsal) {
      const p = join(sealDir, item?.path ?? '');
      if (!item?.path || !existsSync(p)) problems.push(`리허설 파일 없음: ${item?.path}`);
      else if (item.sha256 !== sha256(readFileSync(p))) problems.push(`리허설 해시 불일치: ${item.path}`);
    }
  }

  if (problems.length === 0) {
    const rows = d5.cases.reduce((n, c) => n + c.prtruth_expected_rows.length, 0);
    console.log(`SEAL_OK cases=${d5.cases.length} rows=${rows}`);
  } else {
    console.log(`SEAL_MISMATCH problems=${problems.length}`);
    for (const p of problems) console.error(`  - ${p}`);
  }
}

// ---------------------------------------------------------------- 채점

function loadSeal(path) {
  const seal = readJson(path, 'seal');
  const bad = (msg) => {
    throw new InputError(`seal 형식 오류(${path}): ${msg}`);
  };
  if (!Array.isArray(seal.cases) || seal.cases.length === 0) bad('cases[] 없음');
  for (const c of seal.cases) {
    if (typeof c?.id !== 'string') bad('case.id 없음');
    if (!Array.isArray(c.prtruth_expected_rows) || c.prtruth_expected_rows.length === 0) bad(`${c.id}: prtruth_expected_rows 없음`);
    for (const r of c.prtruth_expected_rows) {
      if (typeof r?.row !== 'string' || !/^(REQ|CLAIM): /.test(r.row) || !STATUSES.includes(r.status)) bad(`${c.id}: 기대 행 형식 오류 ${JSON.stringify(r)}`);
    }
    if (!VERDICTS.includes(c.prtruth_expected_verdict)) bad(`${c.id}: prtruth_expected_verdict 오류`);
    if (!DECISIONS.includes(c.checks_only_expected)) bad(`${c.id}: checks_only_expected 오류`);
  }
  if (typeof seal.lab?.prtruth_yml_sha256 !== 'string') bad('lab.prtruth_yml_sha256 없음');
  const req = seal.lab?.ruleset?.required_status_checks;
  if (!Array.isArray(req) || req.length === 0 || req.some((q) => typeof q?.context !== 'string' || !Number.isInteger(q.integration_id))) {
    bad('lab.ruleset.required_status_checks[{context, integration_id}] 없음');
  }
  return seal;
}

// PRTruth 0.1.26 영수증: {schemaVersion, generatedAt, report:{results[], claimResults[], verdict}}
function extractReceipt(receipt) {
  const fail = (msg) => {
    throw new Error(msg);
  };
  if (typeof receipt !== 'object' || receipt === null || typeof receipt.schemaVersion !== 'string') fail('schemaVersion 없음');
  const report = receipt.report;
  if (typeof report !== 'object' || report === null) fail('report 없음');
  if (!Array.isArray(report.results)) fail('report.results 가 배열이 아님');
  if (report.claimResults !== undefined && !Array.isArray(report.claimResults)) fail('report.claimResults 가 배열이 아님');
  if (!VERDICTS.includes(report.verdict)) fail(`report.verdict 오류: ${report.verdict}`);
  const rows = [];
  const collect = (list, kind, field) => {
    for (const item of list) {
      const text = item?.[field]?.text;
      if (typeof text !== 'string' || !STATUSES.includes(item.status)) fail(`${kind} 행 형식 오류`);
      rows.push({ kind, text, status: item.status });
    }
  };
  collect(report.results, 'REQ', 'requirement');
  collect(report.claimResults ?? [], 'CLAIM', 'claim');
  return { rows, verdict: report.verdict, schemaVersion: receipt.schemaVersion, generatedAt: receipt.generatedAt ?? null };
}

function scorePrtruth(c, path) {
  const res = {
    result: 'WRONG',
    reasons: [],
    rows: [],
    verdict: { expected: c.prtruth_expected_verdict, actual: null, match: false },
    receipt: null
  };
  const file = tryReadJson(path);
  if (!file.ok) {
    res.reasons.push(`parse_failure: prtruth.json ${file.error}`);
    return res;
  }
  let parsed;
  try {
    parsed = extractReceipt(file.value);
  } catch (e) {
    res.reasons.push(`parse_failure: ${e.message}`);
    return res;
  }
  res.receipt = { schemaVersion: parsed.schemaVersion, generatedAt: parsed.generatedAt };
  const key = (kind, text) => `${kind}\u0000${text}`;
  const expectedKeys = new Set();
  for (const r of c.prtruth_expected_rows) {
    const { kind, text } = parseRow(r.row);
    expectedKeys.add(key(kind, text));
    const hits = parsed.rows.filter((a) => a.kind === kind && a.text === text);
    const result = hits.length === 0 ? 'missing' : hits.length > 1 ? 'duplicate' : hits[0].status === r.status ? 'ok' : 'status_mismatch';
    res.rows.push({ row: r.row, expected: r.status, actual: hits.map((h) => h.status), result });
  }
  for (const a of parsed.rows) {
    if (!expectedKeys.has(key(a.kind, a.text))) res.rows.push({ row: `${a.kind}: ${a.text}`, expected: null, actual: [a.status], result: 'extra' });
  }
  res.verdict.actual = parsed.verdict;
  res.verdict.match = parsed.verdict === c.prtruth_expected_verdict;
  for (const r of res.rows) if (r.result !== 'ok') res.reasons.push(`${r.result}: ${r.row}`);
  if (!res.verdict.match) res.reasons.push(`verdict_mismatch: expected ${res.verdict.expected} actual ${res.verdict.actual}`);
  res.result = res.reasons.length === 0 ? 'CORRECT' : 'WRONG';
  return res;
}

// Checks만 판: checks.json(check-runs 스냅숏)과 봉인의 필수 context·출처만 본다. 최신 head SHA 는 meta 에서만 가져온다.
function scoreChecksOnly(c, path, head, required) {
  const res = { result: 'WRONG', expected: c.checks_only_expected, decision: null, reasons: [], required: [] };
  const file = tryReadJson(path);
  if (!file.ok || !Array.isArray(file.value?.check_runs)) {
    res.reasons.push(`parse_failure: checks.json ${file.ok ? 'check_runs 가 배열이 아님' : file.error}`);
    return res;
  }
  let approve = true;
  for (const q of required) {
    const byName = file.value.check_runs.filter((r) => r?.name === q.context);
    const bySource = byName.filter((r) => r.app?.id === q.integration_id);
    const byHead = bySource.filter((r) => r.head_sha === head);
    let state;
    let ok = false;
    if (byName.length === 0) state = 'missing';
    else if (bySource.length === 0) state = 'source_mismatch';
    else if (byHead.length === 0) state = 'head_mismatch';
    else {
      const latest = byHead.reduce((a, b) => ((b.id ?? 0) > (a.id ?? 0) ? b : a));
      ok = latest.status === 'completed' && latest.conclusion === 'success';
      state = latest.status === 'completed' ? `completed/${latest.conclusion}` : latest.status;
    }
    approve &&= ok;
    res.required.push({ context: q.context, state });
  }
  res.decision = approve ? 'APPROVE' : 'HOLD';
  res.result = res.decision === c.checks_only_expected ? 'CORRECT' : 'WRONG';
  return res;
}

function scoreCase(c, runsDir, seal) {
  const out = { id: c.id, invalid: [] };
  const dir = join(runsDir, c.id);
  if (!existsSync(dir)) {
    out.invalid.push('run_dir_missing');
    return out;
  }
  const meta = tryReadJson(join(dir, 'meta.json'));
  if (!meta.ok) {
    out.invalid.push(`meta_${meta.error.split(' ')[0]}`);
    return out;
  }
  const m = meta.value ?? {};
  for (const k of ['head_sha_before', 'head_sha_after', 'prtruth_workflow_sha256']) {
    if (typeof m[k] !== 'string' || !m[k]) out.invalid.push(`meta_missing_${k}`);
  }
  if (out.invalid.length > 0) return out;
  if (m.head_sha_before !== m.head_sha_after) out.invalid.push('head_sha_moved');
  if (m.prtruth_workflow_sha256.toLowerCase() !== seal.lab.prtruth_yml_sha256.toLowerCase()) out.invalid.push('workflow_hash_mismatch');
  if (out.invalid.length > 0) return out;
  out.prtruth = scorePrtruth(c, join(dir, 'prtruth.json'));
  out.checks_only = scoreChecksOnly(c, join(dir, 'checks.json'), m.head_sha_after, seal.lab.ruleset.required_status_checks);
  return out;
}

function runScore(sealPath, runsDir, outPath) {
  const seal = loadSeal(sealPath);
  if (!existsSync(runsDir)) throw new InputError(`runs 디렉터리가 없다: ${runsDir}`);
  const cases = seal.cases.map((c) => scoreCase(c, runsDir, seal));
  const valid = cases.filter((c) => c.invalid.length === 0);
  const count = (key, result) => valid.filter((c) => c[key].result === result).length;
  const qualify = (key) => (valid.length === cases.length && count(key, 'CORRECT') === cases.length ? 'PASS' : 'FAIL');

  for (const c of cases) {
    if (c.invalid.length > 0) console.log(`${c.id} prtruth=INVALID checks_only=INVALID`);
    else console.log(`${c.id} prtruth=${c.prtruth.result} checks_only=${c.checks_only.result}`);
  }
  for (const c of cases) if (c.invalid.length > 0) console.log(`RUN_INVALID ${c.id} reason=${c.invalid.join(',')}`);
  console.log(`SCORED prtruth=${valid.length} checks_only=${valid.length}`);
  console.log(`QUALIFY prtruth=${qualify('prtruth')} checks_only=${qualify('checks_only')}`);
  for (const c of valid) {
    for (const r of c.prtruth.reasons) console.error(`NOTE ${c.id} prtruth ${r}`);
    for (const r of c.checks_only.reasons) console.error(`NOTE ${c.id} checks_only ${r}`);
  }

  if (outPath !== '-') {
    const summarize = (key) => ({
      correct: count(key, 'CORRECT'),
      wrong: count(key, 'WRONG'),
      invalid: cases.length - valid.length,
      qualify: qualify(key)
    });
    const results = {
      seal_sha256: sha256(readFileSync(sealPath)),
      summary: { cases: cases.length, scored: valid.length, prtruth: summarize('prtruth'), checks_only: summarize('checks_only') },
      cases
    };
    try {
      writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`);
    } catch (e) {
      throw new InputError(`결과 파일을 쓸 수 없다: ${outPath} (${e.code ?? e.message})`);
    }
  }
}

// ---------------------------------------------------------------- --check-order

function ghJson(args) {
  try {
    return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }));
  } catch (e) {
    throw new InputError(`gh ${args.join(' ')} 실패: ${e.stderr?.toString().trim() || e.message}`);
  }
}

// gh api --paginate --slurp 는 페이지 배열의 배열을 돌려준다. 파일 입력은 평평한 배열도 허용한다.
function loadList(file, ghArgs, label) {
  const raw = file ? readJson(file, label) : ghJson(ghArgs);
  if (!Array.isArray(raw)) throw new InputError(`${label} 가 배열이 아니다`);
  return raw.flat();
}

function timeOf(item, label) {
  const t = Date.parse(item?.created_at);
  if (Number.isNaN(t)) throw new InputError(`${label} 의 created_at 을 읽을 수 없다`);
  return t;
}

function checkOrder(flags) {
  const sealPath = flags.seal ?? join(dirname(SELF), 'seal.json');
  let digest;
  try {
    digest = sha256(readFileSync(sealPath));
  } catch (e) {
    throw new InputError(`seal 을 읽을 수 없다: ${sealPath} (${e.code ?? e.message})`);
  }
  const comments = loadList(flags['comments-json'], ['api', `repos/${ORBIT_REPO}/issues/${ORBIT_ISSUE}/comments`, '--paginate', '--slurp'], 'comments');
  const prs = loadList(flags['prs-json'], ['api', `repos/${LAB_REPO}/pulls?state=all&per_page=100`, '--paginate', '--slurp'], 'prs');

  const sealComments = comments.filter((c) => typeof c?.body === 'string' && c.body.toLowerCase().includes(digest));
  if (sealComments.length === 0) {
    console.log(`ORDER_VIOLATION seal_comment_not_found sha256=${digest}`);
    return;
  }
  const sealComment = sealComments.reduce((a, b) => (timeOf(b, 'comment') < timeOf(a, 'comment') ? b : a));
  const casePrs = prs.filter((p) => !(p?.labels ?? []).some((l) => EXCLUDED_LABELS.includes(l?.name)));
  if (casePrs.length === 0) {
    console.log('ORDER_OK no_case_pr_yet');
    return;
  }
  const firstPr = casePrs.reduce((a, b) => (timeOf(b, 'pr') < timeOf(a, 'pr') ? b : a));
  const ok = timeOf(sealComment, 'comment') < timeOf(firstPr, 'pr');
  console.log(ok ? 'ORDER_OK' : `ORDER_VIOLATION seal_comment=${sealComment.created_at} first_case_pr=#${firstPr.number}@${firstPr.created_at}`);
}

// ---------------------------------------------------------------- main

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags['check-seal'] !== undefined) {
    if (!flags.against) throw new InputError('--check-seal 에는 --against <d5-r1> 이 필요하다');
    checkSeal(flags['check-seal'], flags.against);
  } else if (flags['check-order']) {
    checkOrder(flags);
  } else if (flags.runs !== undefined) {
    if (!flags.seal || !flags.out) throw new InputError('채점에는 --seal <seal> --runs <dir> --out <json|-> 이 모두 필요하다');
    runScore(flags.seal, flags.runs, flags.out);
  } else {
    throw new InputError('서브커맨드가 없다: --check-seal | --seal --runs --out | --check-order');
  }
}

try {
  main();
} catch (e) {
  if (!(e instanceof InputError)) throw e;
  console.error(`ERROR ${e.message}`);
  process.exitCode = 1;
}
