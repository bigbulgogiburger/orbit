// 저장소 경로 예시를 Orbit 이 도는 PC 의 운영체제에 맞춘다(ORB-217) — 세션의 platform(서버 process.platform).
export function repoPathExample(platform: string | undefined): string {
  if (platform === "win32") return "D:\\work\\my-repo";
  if (platform === "darwin") return "/Users/me/work/my-repo";
  return "/home/me/work/my-repo";
}

/** SSH 실행 파일 예시도 이 PC 운영체제에 맞춘다(ORB-241 후속 S030·S103 — 맥에서 Windows 경로가 보였다). */
export function sshPathExample(platform: string | undefined): string {
  if (platform === "win32") return "C:\\Program Files\\Git\\usr\\bin\\ssh.exe";
  return "/usr/bin/ssh";
}

/** 폴더 찾기 API 주소 — 경로 없으면 서버가 홈부터 읽는다. */
export function foldersUrl(path: string | null, hidden: boolean): string {
  const q = new URLSearchParams();
  if (path !== null && path !== "") q.set("path", path);
  if (hidden) q.set("hidden", "1");
  const s = q.toString();
  return s === "" ? "/api/fs/dirs" : `/api/fs/dirs?${s}`;
}

/** 마지막에 시작한 요청만 "최신" — 늦게 온 이전 답이 지금 목록·오류·로딩 표시를 덮지 않게(ORB-217). */
export function latestGate(): { start: () => number; isLatest: (seq: number) => boolean } {
  let last = 0;
  return { start: () => ++last, isLatest: (seq) => seq === last };
}
