#!/usr/bin/env node
// 측정용 브라우저 CLI — node bin/web.mjs <세션> <명령> [인자…]
//  start [폭 높이] · stop · goto <url> · reload · back · snap · text [css]
//  click <@n|글자|css=…> [--force] · hover <대상> · fill <대상> <값> · type <글자> · select <대상> <값> · options <대상>
//  press <Enter|Escape|Tab|Control+k|Shift+Enter|…> · wait <글자> [ms] · sleep <ms>
//  shot <이름> [--full] · shots6 <이름>(1280·768·360 × 라이트·다크 한 번에) · eval <js> · api <METHOD> <경로> [json]
//  viewport <폭> <높이> · theme <light|dark> · motion <reduce|no-preference> · overflow · errors · net
//  mark <종류> <글…>   기록만 남긴다 — 종류: step(단계 시작) · stuck(걸린 지점) · waste(헛누름) · model-start/model-end(모델·검사 대기) · done · note
// 로그인: goto 127.0.0.1:<로그인 중계 포트>/login/<홈>[/<사람>]  (링크는 드러나지 않는다)
// BENCH_RUN(회차 폴더)이 있어야 한다 — 기록 <BENCH_RUN>/<세션>/actions.jsonl, 사진 <BENCH_RUN>/<세션>/shots/.
import { loopback, DRIVER_PORT } from "./lib.mjs";
const [session, cmd, ...args] = process.argv.slice(2);
if (!session || !cmd) { console.error("사용법: web.mjs <세션> <명령> [인자…]"); process.exit(2); }
const run = process.env.BENCH_RUN;
if (!run) { console.error("BENCH_RUN 이 필요하다(회차 폴더)"); process.exit(2); }
const base = `${run.replace(/\\/g, "/")}/${session}`;
// Git Bash 는 / 로 시작하는 인자를 Git 설치 폴더 아래의 경로 로 바꿔 버린다 — 화면에 넣을 값(서버 경로 등)은 원래대로 되돌린다.
if (["fill", "type", "wait", "click", "select"].includes(cmd)) for (let i = 0; i < args.length; i++) args[i] = String(args[i]).replace(/^[A-Za-z]:[\\/]Program Files[\\/]Git[\\/]/, "/");
if (cmd === "shot" || cmd === "shots6") args[0] = `${base}/shots/${String(args[0] ?? "shot").replace(/\.png$/, "")}${cmd === "shot" ? ".png" : ""}`;
const r = await fetch(`${loopback(DRIVER_PORT)}/`, { method: "POST", body: JSON.stringify({ session, cmd, args, run }) }).catch((e) => ({ err: e }));
if (r.err) { console.error("드라이버에 연결 못 함: " + r.err.message); process.exit(3); }
const j = await r.json();
if (!j.ok) { console.error("실패: " + j.error); process.exit(1); }
const v = j.result;
if (cmd === "snap") {
  console.log("URL " + v.url); console.log("TITLE " + v.title);
  for (const h of v.heads) console.log(h);
  for (const it of v.items) console.log(it);
} else if (typeof v === "string") console.log(v);
else console.log(JSON.stringify(v, null, cmd === "api" ? 1 : 0));
