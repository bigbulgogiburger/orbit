// 실행 장소 검진 표지(ORB-297 S60·S61) - 화면이 서버가 기억한 마지막 검진과 방금 누른 검진을 한 상태로 보이게.
import { josa } from "./plain.ts";

export function doctorReasonText(reason: string): string {
  const previous = /^설치 안 됨 - PATH 에서 (docker|ssh) 실행 파일을 찾지 못했어요\. \1 을 설치한 뒤 Orbit 데몬을 다시 띄우고 헬스 체크를 다시 눌러 주세요$/.exec(reason)?.[1];
  const tool = previous ?? (reason === "설치 안 됨 - docker 를 PATH 에서 찾지 못했어요" ? "docker" : undefined);
  return tool ? `이 PC에서 ${tool} 실행 파일을 찾지 못했어요. ${tool}${josa(tool, "을", "를")} 설치하고 Orbit을 다시 띄워 주세요. 실행 환경에서 「연결 확인」을 눌러 주세요.` : reason;
}
/** 방금 이 화면에서 누른 검진과 서버가 기억한 마지막 검진 중 늦은 것 - 새로 고침 뒤에도 서버 것이 보인다(ORB-297 S61). */
export const newerDoctor = <D extends { at?: string }>(mine: D | null, server: D | null | undefined): D | null =>
  !mine ? server ?? null : !server ? mine : (server.at ?? "") >= (mine.at ?? "") ? server : mine;
/**
 * 도구 표의 docker 표지(ORB-297 S60) - 기본 엔진에 못 닿은 것은 '쓸 수 없음'(프로그램 없음)이 아니라 '기본 엔진 꺼짐'.
 * 다른 context 장소의 '엔진 연결 됨'과 한 화면에서 엇갈리지 않게 한다. 프로그램이 없거나 답이 이상하면 그대로 '쓸 수 없음'.
 */
export const toolVerdict = (d: { ok: boolean; reason: string | null }): string =>
  d.ok ? "이 PC 에 있음" : d.reason?.startsWith("데몬 꺼짐") ? "기본 엔진 꺼짐" : "쓸 수 없음";
