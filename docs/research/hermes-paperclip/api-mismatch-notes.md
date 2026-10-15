# API lexical 미일치 재검증 — shipped UI ↔ shipped server

`reports/api-surface.json`의 lexical 후보를 실제 배포 JS로 확인했다. 모든 파일 경로는 `shipped/server/package` 기준이다. 설치·서버/API 실행·REA 호출·<orbit> 변경은 하지 않았다. 행/열은 1-based, byte offset은 실제 파일 UTF-8 bytes의 0-based다. UI 표의 offset은 lexical 도구가 찾은 `ie.post`/`Ee.get`/`ze.post` 등 호출 시작을 가리킨다.

**결론:** 요청받은 chat GET/POST, workspace repair POST, company import POST, plugin DELETE 다섯 method/path 후보는 모두 배포 서버의 같은 메서드 경로로 해소된다. 아래 범위에서 실제 route 부재 또는 method mismatch를 발견하지 않았다. 기존 lexical unmatched는 dynamic method, constant route argument, wildcard path parameter, query suffix 때문에 생긴 추출 한계다. 이 결론은 HTTP 성공·권한·실행 결과 검증이 아니다.

## wrapper가 실제 /api 요청을 만드는 근거

- `ui-dist/assets/agent-avatar-url-fEmcDqiX.js:64`, column32029, byte129525: `var Rf="/api"`.
- 같은 파일 `:64`, column32513, byte130009: `async function $f(e,t){...fetch(\`${Rf}${e}\`,{credentials:"include",...t,headers:o})...}`.
- 같은 파일 `:64`, column33960, byte131456: `var ie={get:...post:...postForm:...}`. POST는 request helper에 method POST, GET은 GET을 넘긴다.
- 같은 파일 export `:92`, column384143, byte756278: `ie as Tr`. index는 `Tr as Ee`로 import(`ui-dist/assets/index-xCoSuYwt.js:2`, column821, byte2878), router는 `Tr as p`(`ui-dist/assets/router-ByYbJGEF.js:1`, column158, byte157), routine dialog는 `Tr as ze`(`ui-dist/assets/RoutineRunVariablesDialog-Dv-XXlk2.js:1`, column262, byte261). 따라서 이 호출들은 임의 로컬 함수 이름 유사성에만 기대지 않고 같은 API request wrapper로 연결된다.

## 1. GET/POST company chats — 동적 메서드 누락

| 배포 UI 근거 | 호출 문맥 | 배포 server 근거 | 판정 |
|---|---|---|---|
| `ui-dist/assets/index-xCoSuYwt.js:369`, C13035, byte1315171 | `get:r((e,s)=>Ee.get(\`/companies/${e}/chats/${encodeURIComponent(s)}\`),"get")` | `dist/routes/issues.js:12394–12395`, C9/byte586555 at12395: `for (const method of ["get", "post"]) { router[method]("/companies/:companyId/chats/:agentRef", ...) }` | GET 경로 존재. literal `router.get`만 찾는 추출이 놓침. |
| 같은 UI `:369`, C13115, byte1315251 | `ensure:r((e,s)=>Ee.post(\`/companies/${e}/chats/${encodeURIComponent(s)}\`,{}),"ensure")` | 위와 같은 dynamic registration의 POST | POST 경로 존재. method mismatch 아님. |

실제 UI 사용 참조도 있다. `c3.ensure`는 `ui-dist/assets/index-xCoSuYwt.js:369` C14043/byte1316179의 useOpenAgentChat callback에서 부르고, chat detail의 queryFn은 `:516` C35777/byte3733422에서 `c3.get(s,h.id)`를 부른다. 첫 send/create 경로도 `:516` C36185/byte3733830의 c3.ensure다.

`dist/app.js:655–659`는 issueRoutes를 api에, `:752`는 api를 `/api`에 mount한다. 서버 GET는 existing conversation 또는 null 반환, POST는 existing을 재사용하고 없으면 conversation issue를 생성한다(`dist/routes/issues.js:12408–12423`). company access+board user 필요(`:12396–12399`), experimental.enableAgentChat가 false이면 **등록된 핸들러 내부에서** 404 Agent Chat is disabled를 낸다(`:12400–12401`). 그러므로 그 404를 route 부재로 분류하면 틀린다.

## 2. POST workspace runtime-commands/repair — wildcard action

- UI: `ui-dist/assets/RoutineRunVariablesDialog-Dv-XXlk2.js:5`, C78765, byte103628: `repair:a(e=>ze.post(\`/execution-workspaces/${e}/runtime-commands/repair\`,{}),"repair")`.
- Server: `dist/routes/execution-workspaces.js:909`, C5, byte49410: `router.post("/execution-workspaces/:id/runtime-commands/:action", validate(workspaceRuntimeControlTargetSchema), handleExecutionWorkspaceRuntimeCommand)`.
- `dist/app.js:587`의 executionWorkspaceRoutes mount→`:752`의 `/api`가 prefix다.
- 핸들러는 action lowercase 후 start/stop/restart/**repair**/run을 허용한다(`dist/routes/execution-workspaces.js:221–227`). repair 분기와 repairRestartsRuntimeServices도 있다(`:272`, `:817–827`). 따라서 route 등록뿐 아니라 repair라는 action 수락 근거도 있다.
- 권한 확인과 workspace가 없는 경우, local cwd가 없는 경우 404/422가 가능하다(`:228–240`). empty body의 shared schema 통과 여부/실제 repair 성공은 실행하지 않아 미확정이다. UI `repair` wrapper 존재는 확정하지만 직접 `.repair(` 사용 참조는 273개 built JS assets scan에서 발견하지 못했다. 다른 동적 호출 경로의 존재를 배제하지 않는다.

## 3. POST company import — 상수 route 인수

| UI 파일 위치 | 호출 |
|---|---|
| `ui-dist/assets/agent-avatar-url-fEmcDqiX.js:64`, C36026, byte133522 | `importBundle:n(e=>ie.post("/companies/import",e),"importBundle")` |
| 같은 파일 `:64`, C36096, byte133592 | `importBundleAsync:n(e=>ie.post("/companies/import?async=1",e),"importBundleAsync")` |
| 같은 파일 `:64`, C36190, byte133686 | `importBundlePackageAsync:n((e,t)=>ie.postForm("/companies/import?async=1",Rn(e,t)),...)` |

`dist/routes/company-import-paths.js:1`, C1, byte0은 `export const COMPANY_IMPORT_ROUTE_PATH = "/import"`를 정의한다. `dist/routes/companies.js:22`가 import하고 `:578`, C5, byte29002는 `router.post(COMPANY_IMPORT_ROUTE_PATH, ...)`를 등록한다. `dist/app.js:483`의 `/companies`와 `:752`의 `/api` mount를 합치면 **POST /api/companies/import**다. async query suffix는 method/path를 바꾸지 않는다. `dist/routes/companies.js:199`는 `req.query.async === "1"` 또는 cloud async header를 선택한다.

실제 사용 참조: `ui-dist/assets/index-xCoSuYwt.js:760`, C99364, byte6041664의 import mutation은 `vl.importBundlePackageAsync(...)` 또는 `vl.importBundleAsync(...)`를 부른다. 서버 importFloor는 cloud-managed 또는 operator-hidden import 설정이면 forbidden(`dist/routes/companies.js:456–465`), route는 assertBoard를 한다(`:579`). 따라서 런타임 설정/권한 거절이 있어도 등록 부재는 아니다.

## 4. DELETE plugin — 두 번째 동적 조각은 query

- UI: `ui-dist/assets/index-xCoSuYwt.js:36`, C52402, byte212264: `uninstall:r((e,s)=>Ee.delete(\`/plugins/${e}${s?"?purge=true":""}\`),"uninstall")`.
- Server: `dist/routes/plugins.js:1537`, C5, byte64250: `router.delete("/plugins/:pluginId", ...)`.
- `dist/routes/plugins.js:1541`은 `const purge = req.query.purge === "true"`로 query를 해석한다. `:1548`에서 lifecycle.unload(plugin.id,purge), `:1555`에서 result를 반환한다.
- `dist/app.js:730`, `:752`가 plugin router와 `/api` mount다. `/plugins/{param}{param}`의 두 번째 placeholder를 두 번째 path parameter로 해석한 lexical 비교가 원인이다.
- 실제 use 참조는 `ui-dist/assets/index-xCoSuYwt.js:782`, C47579, byte6251164의 mutationFn `ll.uninstall(E)`다. assertInstanceAdmin와 management visibility가 있으며(`dist/routes/plugins.js:1538–1539`) 없는 plugin은404, lifecycle 오류는400(`:1543–1559`). 경로 존재와 요청 성공은 구분한다.

## 5. 대표 server-only 후보를 다시 분류

273개 `ui-dist/assets/*.js` 전체를 literal token과 method property로 정적 검색했다. 이 검색은 lexical 도구가 놓친 builder를 발견하는 보조 근거이며, 어떠한 문자열 분해·동적 실행 경로도 존재하지 않는다는 전역 증명은 아니다.

| API | shipped server anchor | built UI 근거/분류 |
|---|---|---|
| POST `/api/companies/:companyId/cost-events` | `dist/routes/costs.js:82`, C5, byte3516 | `cost-events` token0, api-surface.json UI 후보0. **검색 범위 내 UI request 참조 미발견**. agent 자기 비용 보고 API(`:85–91`); internal adapter 결과도 costService로 기록(`dist/services/heartbeat.js:14020–14038`). 불필요 서버 API로 판정하지 않는다. |
| POST `/api/issues/:id/checkout` | `dist/routes/issues.js:10707`, C5, byte505490 | UI API wrapper **있음**: `ui-dist/assets/router-ByYbJGEF.js:15`, C23430, byte65841, `checkout:a((e,t)=>p.post(\`/issues/${e}/checkout\`,{agentId:t,expectedStatuses:["todo","backlog","blocked","in_review"]}),"checkout")`. server-only 후보가 아님. UI 직접 `.checkout(` search는 Mermaid gitGraph 하나뿐이므로 wrapper의 실제 UI 사용·동적 dispatch reachability는 **미확정**. |
| POST `/api/routine-triggers/public/:publicId/fire` | `dist/routes/routines.js:578`, C5, byte26025 | `routine-triggers/public` 및 `/public/` token0. **검색 범위 내 UI request 참조 미발견**. 외부 공개 webhook ingress이며 header/rawBody 검증으로 들어감(`:585–595`). UI가 트리거 구성/복사만 하고 외부 시스템이 호출하는 구조와 양립한다. 실제 외부 호출은 미확정. |
| POST `/api/agents/:id/heartbeat/invoke` | `dist/routes/agents.js:5247`, C5, byte288322 | **UI 요청 구현+사용 참조 있음**, lexical builder 누락. `ui-dist/assets/agents-Cf2S6arr.js:1`, C9218, byte9217: `invoke:o((e,t,n={})=>a.post(i(e,t,"/heartbeat/invoke"),n),"invoke")`. URL builder `:1`, C4569, byte4568: `function i(e,t,n=""){return R(\`/agents/${encodeURIComponent(e)}${n}\`,t)}`; R는 companyId query 부가. actual component 참조 `ui-dist/assets/index-xCoSuYwt.js:441` C24730/byte2650759 및 C25321/byte2651350에서 `$t.invoke(...)`. server-only로 분류하면 틀림. |
| POST `/api/companies/:companyId/finance-events` | `dist/routes/costs.js:106`, C5, byte4511 | `finance-events` token은 UI에서 queryKey 하나와 GET wrapper 하나만 발견. **POST ingestion request 참조 미발견**. server는 board+company 제한(`:107–112`). finance 읽기 화면 존재를 POST 사용으로 해석하면 안 됨. |
| GET `/api/companies/:companyId/costs/finance-events` | `dist/routes/costs.js:215`, C5, byte9370 | UI wrapper 있음: `ui-dist/assets/index-xCoSuYwt.js:538` C52921/byte4302572: `financeEvents:r((e,s,n,a=100)=>Ee.get(\`/companies/${e}/costs/finance-events${ZPt(s,n,a)}\`),"financeEvents")`. ZPt는 URLSearchParams(from,to,limit)를 `?`로 부가하므로 unresolved path suffix가 아님. |

`heartbeat/invoke` UI `a`는 `Tr as a` from agent-avatar-url shared wrapper(`ui-dist/assets/agents-Cf2S6arr.js:1` C145/byte144)다. suffix builder를 펼치고 query를 분리하면 정확히 서버 POST route와 일치한다.

## 6. 비교표/계수 해석 시 주의

- api-surface.json의 917 server 항목과 646 UI 항목은 **lexical 후보 수**이다. 위 dynamic chat method 두 건과 constant import route는 explicit router.method literal 추출에서 빠졌고, invoke builder는 UI literal-call 추출에서 빠진다. 검증된 전체 API 개수/사용된 HTTP 요청 개수로 표현하면 안 된다.
- 후속 `api-comparison-resolutions.json`에서 기존 36 unmatched를 모두 개별 재검증했다: shared-constant8, dynamic-query-suffix25, dynamic-method2, matched-server-conditional1, still-unknown0. 서버 자체 literal/local constant로 해소한31건과 외부 shared 상수 값에 의존하는 transfer5건을 분리했다. transfer 값은 server가 정확히 의존하는 @paperclipai/shared2026.1012.0과 같은 버전 CLI의 embedded shared initializer(`shipped/paperclipai/package/dist/index.js:56456`) 및 UI ur 상수로 추론했으며, 설치된 외부 의존성 모듈의 실제 값은 실행 확인하지 않았다. initial610+reviewed36=646은 lexical 후보 대조를 끝낸 수이며 실제 네트워크 요청/전체 런타임 표면 수가 아니다.
- route 부재를 말하려면 built server의 실제 mount, indirect method, imported constant, dynamic router/proxy/plugin 등록까지 제외한 **한정 범위**를 명시해야 한다. 이번 요청 범위에서는 그런 부재 건이 없었다.
- runtime 401/403/404/409/422, hidden/experimental gate, 요청 body validation, 실제 business action 결과는 정적 route 존재와 다르며 실행하지 않았다.
