// 데몬이 함께 돌릴 서비스 모듈 목록. 각 모듈은 읽힐 때 registerService 로 자기를 더한다. 새 서비스는 여기에 한 줄 더한다.
export {};
import "../heartbeat/service.ts";
import "../gateway/index.ts";
import "../brains/readonly-probe.ts";
import "../observe/index.ts";
import "../deploy/service.ts";
