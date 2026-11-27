// 배포 대상(Jenkins) 처음 연결 안내와 "대상 확인" 결과 문장(ORB-221). 화면 문구는 여기 한 곳 - 서버는 조건 id·상태만 보낸다(src/deploy/jenkins.ts jobChecks).
import type { DeployTarget, JobCheck } from "./types.ts";
export { looksLikeJenkinsToken, matchesJenkinsToken, someParameterValue } from "../../../src/deploy/parameter-secrets.ts";

export type DeployTargetList = { targets: DeployTarget[]; defaultTargetId: string | null; canApprove: boolean; canConfigure: boolean };

/** 카드 받는 양식의 접힘(결정 권한이 있을 때만 있다). 배포 칸 자체(deploy-panel)는 접지 않는다. */
export const DEPLOY_FORM_ID = "deploy-card-form";
export type DeployCommitContext = { repoRoot: string; branch: string; remote: string; commit: string };
/** 받는 양식으로 가는 주소. 이유·증거는 자동으로 채우지 않는다. */
export function deployFormHref(projectId: string, targetId?: string, context?: DeployCommitContext): string {
  const commitQuery = context ? `&${new URLSearchParams(context)}` : "";
  return `#/projects/${encodeURIComponent(projectId)}?deploy=1${targetId ? `&deployTarget=${encodeURIComponent(targetId)}` : ""}${commitQuery}`;
}

export function deployFormContext(query: URLSearchParams): DeployCommitContext | undefined {
  if (query.get("deploy") !== "1" || !query.get("deployTarget")) return undefined;
  const repoRoot = query.get("repoRoot"), branch = query.get("branch"), remote = query.get("remote"), commit = query.get("commit");
  if (repoRoot && branch?.trim() && remote?.trim() && commit && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(commit)) return { repoRoot, branch, remote, commit };
}

export const deployTargetEditorId = (targetId: string): string => `deploy-target-${targetId}`;
export const deploySettingsHref = (projectId: string, targetId: string): string =>
  `#/projects/${encodeURIComponent(projectId)}?deploy=target&deployTarget=${encodeURIComponent(targetId)}`;

/** 카드 받는 양식의 접힘을 먼저 편 뒤 그리로 스크롤하고 첫 칸에(칸이 없으면 접힘 제목에) 초점을 준다 - 한 번 눌러 바로 쓸 수 있게. */
export function openDeployForm(doc: Pick<Document, "getElementById"> = document): void {
  // 양식이 없으면(결정 권한 없음·켜진 대상 없음·읽는 중) 배포 칸으로라도 간다 - 누른 것이 아무 일도 안 하지 않게
  const form = doc.getElementById(DEPLOY_FORM_ID) ?? doc.getElementById("deploy-panel");
  if (!form) return;
  if (form.tagName === "DETAILS") (form as HTMLDetailsElement).open = true;
  form.scrollIntoView({ block: "center", behavior: "smooth" });
  const first = form.querySelector<HTMLElement>("input:not([type=hidden]):not([disabled]),select:not([disabled]),textarea:not([disabled])");
  (first ?? form.querySelector<HTMLElement>("summary") ?? form).focus({ preventScroll: true });
}

/** 처음 연결하는 사람이 job 에 갖춰야 할 것 - 화면 체크리스트. */
export const JENKINS_NEEDS: readonly string[] = [
  "job에 ORBIT_DEPLOYMENT_ID와 ORBIT_COMMIT을 하나씩 추가해 주세요.",
  "두 이름에는 문자열 매개변수를 써 주세요. 선택이나 텍스트는 안 돼요.",
  "Git에서 ${ORBIT_COMMIT}을 받아 빌드하도록 설정해 주세요.",
  "Jenkins가 사용한 커밋을 알려 주면 Orbit에서 배포 요청과 대조해요.",
  "토큰을 만든 사용자에게 Overall/Read, Job/Read, Job/Build 권한을 주세요.",
  "매개변수 종류와 job 설정 변경을 확인하려면 Job/ExtendedRead 권한도 주세요.",
  // 권한이 없을 때만 그렇다 - 조건 없는 글머리로 따로 두면 늘 확인하지 않는 것처럼 읽힌다(#436)
  "이 권한이 없으면 job 설정 변경은 보지 못하고 매개변수 이름만 확인해요.",
  '(선택) 앱이 쓰는 커밋을 {"commit":"<40자>"} 형식으로 남겨 주세요.',
  "그 파일을 Jenkins 빌드 결과물로 보관해 주세요.",
];

/** 토큰 만드는 길 - 마법사 로그인 단계의 안내 띠 한 곳에서만 말한다(#436: 준비 안내 접힘에서 또 말했다). 사용자 이름 · 시크릿 저장소는 칸 도움말과 단계 설명이 말한다. */
export const TOKEN_HOW = "Jenkins에서 내 이름 → Security(또는 설정) → API Token → Add new Token을 열어 주세요. 한 번만 보이는 값을 위 「API 토큰」 칸에 넣어 주세요.";

/** Freestyle job 설정 순서. */
export const FREESTYLE_STEPS: readonly string[] = [
  "새 Item → Freestyle project를 만들어요.",
  "General에서 '이 빌드는 매개변수가 있습니다'를 켜고 문자열 매개변수 ORBIT_DEPLOYMENT_ID와 ORBIT_COMMIT을 하나씩 추가해요(기본값은 비워 둬요).",
  "소스 코드 관리 → Git: 저장소 주소를 넣고 Branch Specifier 칸에 ${ORBIT_COMMIT}을 적어요.",
  "Build Steps 에 평소 배포 명령을 넣어요.",
  "(선택) 빌드 후 조치 → Archive the artifacts 로 앱 확인 JSON 파일(예: orbit-deploy.json)을 보관하고, 같은 경로를 3단계의 「앱 확인 파일」 칸에 적어요.",
];

/** Pipeline job(스크립트를 job 에 직접 넣는 방식) 예시. 주소·명령만 바꿔 쓴다. 시험(test/deploy/guide.test.ts)이 이 글자로 만든 job 설정이 Orbit 확인을 통과하는지 본다. */
export const JENKINSFILE_EXAMPLE = `pipeline {
  agent any
  parameters {
    string(name: 'ORBIT_DEPLOYMENT_ID', defaultValue: '', description: 'Orbit 이 채워요')
    string(name: 'ORBIT_COMMIT', defaultValue: '', description: '배포할 40자 커밋 - Orbit 이 채워요')
  }
  stages {
    stage('Checkout') {
      steps {
        // 저장소 주소·자격 증명 id 를 바꾸세요. 커밋은 Orbit 이 넘긴 ORBIT_COMMIT 그대로.
        checkout([$class: 'GitSCM', branches: [[name: params.ORBIT_COMMIT]],
                  userRemoteConfigs: [[url: 'https://git.example.com/team/app.git', credentialsId: 'git-read']]])
      }
    }
    stage('Deploy') {
      steps {
        sh './deploy.sh'   // 평소 배포 명령
      }
    }
    stage('App check') {   // 선택 - 없으면 이 단계를 지우고 앱 확인 파일 칸을 비워 두세요
      steps {
        // 배포한 앱이 알려 주는 커밋을 {"commit":"<40자>"} 모양으로 남겨요(예: 앱의 /version 응답).
        sh 'curl -fsS https://app.example.com/version > orbit-deploy.json'
        archiveArtifacts artifacts: 'orbit-deploy.json'
      }
    }
  }
}`;

export const PIPELINE_FIRST_RUN = "Pipeline은 첫 빌드에서 매개변수를 job에 등록해요. 대상 확인 전에 Jenkins에서 「지금 빌드」를 한 번 눌러 주세요.";

export const ARTIFACT_HINT = "배포한 커밋으로 앱이 도는지 확인할 때 써요.";
export const ARTIFACT_DETAILS = [
  '빌드가 끝나면 Jenkins가 보관한 이 경로의 파일을 읽어서 {"commit":"<40자>"} 가 배포한 커밋과 같은지 봐요.',
  "비우면 빌드가 성공했는지만 확인해요.",
];
export const APP_CHECK_UNSET = "앱 확인 안 함(선택)";
/** 상태 표지(○ 안 씀)와 같이 쓰는 이름 - 표지가 '안 씀'을 말한다. */
export const APP_CHECK_OFF_LABEL = "앱 확인 파일(선택)";
/** 마법사 끝 표의 '앱 확인' 줄 - 줄 이름이 이미 '앱 확인'이라 '앱 확인 안 함'을 되풀이하지 않는다(#436). */
export const APP_CHECK_SKIPPED = "쓰지 않아요. 빌드가 성공했는지만 확인해요.";

/** 완전 삭제(ORB-222 덧붙임) - 한 번도 쓰이지 않은 대상만. 쓰인 대상은 이력 보존을 위해 끄기만. */
/** 카드 받기 폼의 대상(ORB-233): 사람이 고른 것(selected - 아직 안 건드렸으면 null) → 기본 → 쓸 수 있는 대상이 하나뿐이면 그것 → 그 밖엔 없음. 첫 번째를 말없이 고르지 않는다. */
export function pickTarget<T extends { id: string }>(usable: readonly T[], selected: string | null, defaultId: string | null): T | undefined {
  if (selected !== null) return usable.find((t) => t.id === selected);
  return usable.find((t) => t.id === defaultId) ?? (usable.length === 1 ? usable[0] : undefined);
}
/** 켜진 대상이 여럿인데 기본이 없을 때 카드 받기 폼 안내(ORB-233). */
export const DEFAULT_PICK_HINT = "켜진 배포 대상이 여럿이에요 - 위에서 고르거나, 배포 대상 설정에서 '기본으로'를 정해 두면 미리 골라져요.";
export const TARGET_DELETE_CONFIRM = "이 대상을 완전히 지워요. 시크릿 저장소에 넣은 Jenkins 사용자 이름·토큰도 함께 지워져요. 아직 배포 카드나 배포 기록이 없는 대상만 지울 수 있고, 되돌릴 수 없어요.";
export const TARGET_DELETING_NOTE = "지우는 중이에요 - 시크릿 저장소 정리가 끝나지 않았어요. 시크릿 저장소 상태를 확인하고 다시 눌러 마무리해 주세요.";
export const TARGET_KEEP_NOTE = "배포 카드·기록이 있어 지우지 않고 보관해요(이력 보존).";
/** 끄기 확인창 - 받아 둔 열린·접수된 배포 카드가 있으면 그 카드들이 만료된다는 것을 먼저 말한다(ORB-318). */
export function targetOffConfirm(openCards: number): string {
  const base = "끈 대상은 확인·배포 카드를 받지 않고 '꺼진 대상'으로 접혀요. 지우지는 않아요(배포 기록 보존). 다시 켜면 대상 확인을 새로 해야 해요.";
  return openCards > 0 ? `이 대상으로 받아 둔 열린 배포 카드 ${openCards}장(접수된 것 포함)이 만료돼요. ${base}` : base;
}

const CHECK_TEXT: Record<JobCheck["id"], { label: string; fix: string }> = {
  "repository-access": { label: "Jenkins 의 저장소 읽기 권한", fix: "Jenkins 의 SSH 공개 키가 저장소 배포 키로 등록됐는지 확인해 주세요. 또는 job 의 저장소 자격 증명(Credentials)이 맞는지 확인해 주세요." },
  "param:ORBIT_DEPLOYMENT_ID": { label: "문자열 매개변수 ORBIT_DEPLOYMENT_ID", fix: "job 설정 '이 빌드는 매개변수가 있습니다'에 문자열 매개변수 ORBIT_DEPLOYMENT_ID 를 하나 추가해 주세요. Pipeline 이면 Jenkinsfile 에 넣고 한 번 빌드해 주세요." },
  "param:ORBIT_COMMIT": { label: "문자열 매개변수 ORBIT_COMMIT", fix: "job 설정 '이 빌드는 매개변수가 있습니다'에 문자열 매개변수 ORBIT_COMMIT 을 하나 추가해 주세요. Pipeline 이면 Jenkinsfile 에 넣고 한 번 빌드해 주세요." },
  "git:ORBIT_COMMIT": { label: "빌드가 ORBIT_COMMIT 커밋을 받음(Git)", fix: "Git Branch Specifier 를 ${ORBIT_COMMIT} 으로(Pipeline 은 checkout 의 branches 에 params.ORBIT_COMMIT) 바꿔 주세요. 안 하면 배포 결과가 '빌드 커밋 확인 못 함'이 돼요." },
  artifact: { label: "앱 확인 파일 보관", fix: "빌드가 「앱 확인 파일」 칸의 파일을 보관(archiveArtifacts · Archive the artifacts)하는지 확인해 주세요. 안 하면 '앱 자료 미확인'이 돼요." },
};
const STATUS_TEXT: Record<JobCheck["status"], string> = { ok: "됨", missing: "빠짐", unknown: "여기서 못 봄", off: "안 씀" };

export type CheckLine = { id: JobCheck["id"]; label: string; state: string; tone: "ok" | "bad" | "warn" | "muted"; fix: string | null; required: boolean };

/** 서버 조건 목록 → 화면 줄. 필수가 빠지면 bad, 권장이 빠지거나 못 보면 warn, 끈 칸은 muted. 고치는 법은 빠졌거나 못 본 줄에만. */
export function checkLines(checks: readonly JobCheck[]): CheckLine[] {
  return checks.map((c) => {
    const t = CHECK_TEXT[c.id] ?? { label: c.id, fix: "" };
    if (c.id === "repository-access") return { id: c.id, label: t.label, state: "확인 불가 - job 설정 조회로는 저장소 접근을 확인할 수 없어요", tone: "warn", fix: t.fix, required: false };
    const tone = c.status === "ok" ? "ok" : c.status === "off" ? "muted" : c.required && c.status === "missing" ? "bad" : "warn";
    const note = c.status === "unknown" ? " - Pipeline 스크립트·글롭은 Orbit 이 해석하지 않아 직접 확인해 주세요" : "";
    // 끈 앱 확인은 상태 표지가 이미 '안 씀'이라 이름에 '안 함'을 또 쓰지 않는다(#436 - 「○ 안 씀 · 앱 확인 안 함(선택)」)
    const label = c.id === "artifact" && c.status === "off" ? APP_CHECK_OFF_LABEL : t.label;
    return { id: c.id, label, state: STATUS_TEXT[c.status] + note, tone, fix: c.status === "missing" || c.status === "unknown" ? t.fix : null, required: c.required };
  });
}

const IDS = new Set(Object.keys(CHECK_TEXT));
const STATES = new Set(Object.keys(STATUS_TEXT));
/** 응답·오류의 detail.checks 를 모양 검사해서 꺼낸다. 모양이 다르면 null(지어내지 않는다). */
export function checksOf(v: unknown): JobCheck[] | null {
  const raw = (v as { detail?: { checks?: unknown }; checks?: unknown } | null)?.detail?.checks ?? (v as { checks?: unknown } | null)?.checks;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const ok = raw.every((c) => c !== null && typeof c === "object" && IDS.has((c as JobCheck).id) && STATES.has((c as JobCheck).status) && typeof (c as JobCheck).required === "boolean");
  return ok ? (raw as JobCheck[]) : null;
}
