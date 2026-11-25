// 트래커 일감의 웹 주소(ORB-236) - 사람이 눌러 브라우저로 여는 링크와, gh 가 찍은 주소를 알아보는 모양만 둔다.
// Orbit 은 이 주소에 접속하지 않는다. github.com 글자는 이 한 파일에만 있고 이 파일은 네트워크·자식 프로세스를 쓰지 않는다(test/build/egress.test.ts).
export const GITHUB_WEB_ORIGIN = "https://github.com";

/** GitHub 이슈의 웹 주소. */
export function githubIssueUrl(repo: string, n: number | string): string {
  return `${GITHUB_WEB_ORIGIN}/${repo}/issues/${n}`;
}

/** gh issue create 가 마지막 줄에 찍는 이슈 주소 모양 - 번호(1~10자리)를 잡는다. repo 의 점은 글자 그대로. */
export function githubIssueUrlPattern(repo: string): RegExp {
  const esc = (s: string): string => s.replace(/[.]/g, "\\.");
  return new RegExp(`^${esc(GITHUB_WEB_ORIGIN)}/${esc(repo)}/issues/([1-9][0-9]{0,9})\\s*$`);
}
