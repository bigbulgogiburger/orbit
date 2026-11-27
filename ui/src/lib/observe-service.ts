// 서비스(저장소) 고르기와 서비스 지도 표(ORB-476) - React 없는 순수 함수. 프로젝트 화면 · 모니터링 소스 설정 · 연결 마법사가 같이 쓴다.

/** GET /api/projects/:id/services 의 한 줄(서버 src/org/service-map.ts ServiceRow + deployTargetId). */
export type ServiceRow = {
  root: string;
  repoName: string;
  branch: string;
  commit: string | null;
  service: { name: string; provides: string[]; consumes: string[]; deployTarget?: string } | null;
  problem: string | null;
  /** 같은 프로젝트의 켜진 배포 대상 중 이름이 같은 하나(공백 · 대소문자 무시). 없으면 칸이 없다. */
  deployTargetId?: string;
};
export type ServiceList = { services: ServiceRow[] };
type RepoLike = { rootCommit: string; name: string };

/** 고르기 한 줄의 글 - 서비스 이름이 있으면 「<서비스> (<저장소>)」, 없으면 저장소 이름. */
export function serviceLabel(repo: RepoLike, rows?: readonly ServiceRow[] | null): string {
  const name = rows?.find((r) => r.root === repo.rootCommit)?.service?.name;
  return name && name !== repo.name ? `${name} (${repo.name})` : repo.name;
}

export const SERVICE_NONE = "정하지 않음";
/** 서비스(저장소) 고르기 도움말 - 배정 순서는 저장소 담당 먼저(2026-11-27 사용자 결정). 연결 마법사 · 클라우드 소스 만들기 · 소스 설정이 같이 쓴다. */
export const SERVICE_ROUTE_HELP = "새 사고 이슈에 이 저장소가 붙어요. 사고 이슈는 이 저장소의 담당에게 먼저 가요. 저장소 담당을 정하지 않으면 소스 담당에게 가요.";
/** 프로젝트 화면 저장소 담당 고르기 도움말. */
export const REPO_AGENT_HELP = "이 저장소를 고른 모니터링 소스의 사고 이슈가 이 에이전트에게 먼저 가요. 정하지 않으면 소스 담당에게 가요.";

/**
 * 서비스(저장소) 고르기 목록 - 맨 앞은 「정하지 않음」(빈 값). 지금 값이 프로젝트에서 빠진 저장소면 그 사실을 보이는 줄을 하나 남긴다
 * (말없이 「정하지 않음」으로 보이면 저장했을 때 값이 바뀐 줄 모른다).
 */
export function serviceOptions(repos: readonly RepoLike[], rows?: readonly ServiceRow[] | null, current?: string | null): [string, string][] {
  const out: [string, string][] = [["", SERVICE_NONE], ...repos.map((r) => [r.rootCommit, serviceLabel(r, rows)] as [string, string])];
  if (current && !repos.some((r) => r.rootCommit === current)) out.push([current, "프로젝트에서 빠진 저장소"]);
  return out;
}

/** 칸을 보일까 - 저장소가 둘 이상이거나 이미 고른 값이 있을 때만. 하나뿐이면 Orbit 이 그 저장소로 본다(넣을 칸 최소). */
export const showServicePicker = (repoCount: number, current?: string | null): boolean => repoCount > 1 || !!current;

/** 표가 비었나 - 모든 저장소에 파일이 없을 때(문제 줄 · 읽은 서비스가 하나라도 있으면 비지 않음). */
export const servicesEmpty = (rows: readonly ServiceRow[]): boolean => rows.every((r) => r.service === null && r.problem === null);

/** 읽은 commit 7자(못 찾았으면 "-"). */
export const shortCommit = (c: string | null): string => (c ? c.slice(0, 7) : "-");

/** 목록 칸(제공 · 사용) 글 - 비면 "-". */
export const listText = (xs: readonly string[] | undefined): string => (xs && xs.length > 0 ? xs.join(", ") : "-");

/** 빈 표에 보이는 예시 파일(그대로 복사해 쓸 수 있게). */
export const SERVICE_EXAMPLE = `{
  "name": "결제",
  "provides": ["pay-api"],
  "consumes": ["user-api"],
  "deployTarget": "결제 운영"
}`;
export const SERVICE_PATH = ".orbit/service.json";
export const SERVICE_HOWTO = "이 파일을 저장소의 기본 branch 에 넣으면 여기에 보여요.";
export const SERVICE_FIELDS_HELP = "name 은 서비스 이름, provides 는 내놓는 API, consumes 는 쓰는 API 예요. deployTarget 에 배포 대상 이름을 적으면 그 대상으로 이어져요.";
