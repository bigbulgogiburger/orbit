export const meta = {
  name: 'uat-recheck',
  description: 'UAT 부수 결함 재확인 — e2e 묶음 3개씩 병렬, fresh 직렬, persons 마지막(신원 전환)',
  phases: [
    { title: 'e2e', detail: 'owner stable 세션, 3개씩' },
    { title: 'fresh', detail: 'fresh 데몬, 직렬' },
    { title: 'persons', detail: '다른 사람 신원, 맨 마지막 혼자' },
  ],
}

const A = args
const RUN = A.run
const T = A.tools

const RECHECK = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          result: { type: 'string', enum: ['fixed', 'still', 'blocked'] },
          sev: { type: 'string' },
          evidence: { type: 'string' },
          note: { type: 'string' },
        },
        required: ['id', 'result', 'evidence', 'note'],
      },
    },
    side: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, sev: { type: 'string' }, repro: { type: 'string' }, actual: { type: 'string' } }, required: ['title', 'sev', 'repro', 'actual'] } },
    created_data: { type: 'array', items: { type: 'string' } },
    end_state: { type: 'string' },
    notes: { type: 'string' },
  },
  required: ['items', 'side', 'created_data', 'end_state', 'notes'],
}

const prompt = (kind, ids, k) => [
  `너는 orbit UAT **${A.round || 46}차 부수 결함 재확인** 레인(${kind}-${k})이다. 대상 ${ids.length}건: ${ids.join(', ')}.`,
  `먼저 끝까지 읽을 것: 1) ${A.guide}(절대 규칙·도구·판정·Aside 쓰는 법) 2) ${RUN}/lanes/changes.md(이번 빌드에서 의도해서 바뀐 동작 — 기준) 3) ${RUN}/lanes/recheck.md 에서 대상 항목 절만(## <ID> 머리로 찾기).`,
  `경로: RUN=${RUN} · T=${T}. 측정만 한다 — 코드·설정·서버를 고치지 않는다. 빌드: ${A.build}.`,
  kind === 'e2e' ? `데몬은 e2e(4747). 로그인은 owner stable 세션(\`UAT.login('e2e')\`)만. 사람을 바꿔야 하는 항목은 blocked '[persons 몫]'.`
  : kind === 'fresh' ? `데몬은 fresh(4798). 로그인은 \`UAT.login('fresh')\`. fresh 홈을 비우는 스크립트(fresh-reset.sh)는 다른 레인이 쓰므로 부르지 않는다 — 빈 상태가 필요한 항목은 blocked '[빈 홈 필요]'.`
  : `데몬은 e2e(4747). 항목마다 필요한 사람(approver·viewer 등)으로 \`UAT.login('e2e', '<사람>')\` 하고, 끝나면 owner 로 돌려놓는다.`,
  `UI 는 Aside 브라우저로, 이 레인 전용 탭에서만. 시각 판정은 스크린샷을 저장해 Read 로 직접 연다(증거 경로는 ${RUN}/shots/recheck-<ID>-<설명>.png).`,
  `항목마다 재현 절차를 **그대로** 밟는다. 「고쳐진 동작」이 보이면 fixed, 예전 현상이 다시 보이면 still, 이 환경에서 재현 조건을 못 만들면 blocked(사유 · 시도한 것). 갈래가 여럿이면 하나라도 예전 현상이면 still, 그 갈래를 note 에.`,
  `"화면에 없다"로 still 을 주기 전에 스크롤·다른 탭·새로 읽기를 모두 본다. 예전 현상은 사라졌지만 새로운 문제가 보이면 그 항목은 fixed 로 두고 새 문제를 side 에(재현 절차·실제 모습 포함).`,
  `심각도는 가이드 기준(Critical·Major·Minor). 해요체가 아닌 말·영어 코드 원문·같은 말 두 번·잘림·겹침·대비 부족·꺼진 단추에 이유 없음은 Minor 이상이다.`,
  `결과는 구조화 출력으로만 돌려준다(verdict.py 를 쓰지 않는다). 비밀 값·로그인 링크·쿠키는 어디에도 쓰지 않는다. 손댄 데이터는 원복하고, 못 한 것은 created_data 에.`,
].join('\n')

const opt = (label, phase) => ({ label, phase, schema: RECHECK, model: 'opus', effort: 'high' })

const e2e = A.e2e || [], fresh = A.fresh || [], persons = A.persons || []
const out = { e2e: [], fresh: [], persons: [] }

// e2e 3개씩 병렬 + fresh 직렬을 함께 시작
const runE2e = async () => {
  for (let i = 0; i < e2e.length; i += 3) {
    const group = e2e.slice(i, i + 3)
    const r = await parallel(group.map((ids, j) => () => agent(prompt('e2e', ids, i + j + 1), opt(`e2e-${i + j + 1}`, 'e2e'))))
    out.e2e.push(...r)
    log(`e2e 재확인 ${Math.min(i + 3, e2e.length)}/${e2e.length} 묶음 끝`)
  }
}
const runFresh = async () => {
  for (let i = 0; i < fresh.length; i++) {
    out.fresh.push(await agent(prompt('fresh', fresh[i], i + 1), opt(`fresh-${i + 1}`, 'fresh')))
  }
}
await Promise.all([runE2e(), runFresh()])
for (let i = 0; i < persons.length; i++) {
  out.persons.push(await agent(prompt('persons', persons[i], i + 1), opt(`persons-${i + 1}`, 'persons')))
}
return out
