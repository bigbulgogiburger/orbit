// 등록할 명령 묶음 모듈 목록. 새 묶음은 여기에 한 줄 더한다(읽힐 때 registerCommand 로 자기를 등록한다).
export {};
import "./heartbeat.ts";
import "./budget.ts";
import "../delegate/cli.ts";
import "./memory.ts";
import "./merge.ts";
import "./sm.ts";
import "./exec.ts";
import "./channel.ts";
import "./tracker.ts";
import "./hostchange.ts";
import "./doctor.ts";
import "./observe.ts";
