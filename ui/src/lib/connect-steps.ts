import type { JenkinsVerifyStep, JobParameter } from "../../../src/deploy/types.ts";
import { nextSteps, type NextStep } from "./plain.ts";
import type { SshProbeStep } from "./types.ts";

export type { JenkinsVerifyStep, JobParameter, SshProbeStep };

type Step = SshProbeStep | JenkinsVerifyStep;
type SshProbeAdmission = NonNullable<SshProbeStep["admission"]>;
type Copy = { text: string; next?: string; action?: string; link?: NextStep; command?: string };
type KeyFile = { platform?: string; path: string; username?: string };
export type ConnectStepRow<T extends Step = Step> = Copy & {
  step: T["step"];
  label: string;
  state: "ok" | "need" | "fail" | "skip";
  ms: number | null;
  hostKey?: SshProbeStep["hostKey"];
  problemNext?: SshProbeStep["problemNext"];
};

const sshLabels = { resolve: "주소 찾기", tcp: "포트", hostkey: "서버 확인", auth: "로그인", read: "로그 읽기" };
const sshSuccess = { resolve: "주소를 찾았어요.", tcp: "열려 있어요.", hostkey: "확인한 서버예요.", auth: "서버에 로그인했어요.", read: "로그를 읽었어요." };
const unverified = { text: "이 단계의 결과를 확인하지 못했어요.", action: "다시 시험" };
const sshCopy = new Map<string, Copy>([
  ["resolve-failed", { text: "이 주소를 찾지 못했어요.", next: "주소에 오타가 없는지 확인해 주세요. 사내망 주소면 이 PC가 그 망에 붙어 있어야 해요.", action: "주소 고치기" }],
  ["tcp-failed", { text: "SSH 포트에 닿지 않았어요.", next: "서버 방화벽이나 AWS 보안 그룹이 이 PC의 접속을 허용하는지 확인해 주세요.", action: "포트 고치기" }],
  ["host-unconfirmed", { text: "처음 붙는 서버예요.", next: "처음 붙는 서버라서 맞는 서버인지 한 번만 확인해요. 다음부터는 묻지 않아요.", action: "맞아요, 계속" }],
  ["host-changed", { text: "저장한 지문과 달라요.", next: "서버를 다시 만들었거나 다른 서버일 수 있어요. 관리자에게 확인해 주세요.", action: "서버 다시 확인" }],
  ["fingerprint-mismatch", { text: "서버가 보낸 값이 붙여 넣은 값과 달라요.", next: "주소가 맞는지, 값을 어느 인스턴스에서 받았는지 확인해 주세요.", action: "주소 고치기" }],
  ["key-missing", { text: "이 PC에서 키 파일을 찾지 못했어요.", next: "~/.ssh/나 .pem 파일을 내려받은 폴더를 찾아보세요.", action: "키 파일 경로 고치기" }],
  ["key-unreadable", { text: "키 파일을 읽을 권한을 확인해 주세요.", next: "이 PC에서 키 파일을 내 계정만 읽을 수 있게 해 주세요.", action: "키 파일 경로 고치기" }],
  ["key-permissions", { text: "다른 계정도 키 파일을 읽을 수 있어서 SSH가 거절했어요.", next: "Windows는 PowerShell에서 icacls로, macOS와 Linux에서는 chmod 600으로 키 파일 권한을 바꿔 주세요.", action: "다시 시험" }],
  ["key-format", { text: "개인 키 파일 모양이 아니에요.", next: "공개 키(.pub) 대신 개인 키 파일을 골라 주세요.", action: "키 파일 경로 고치기" }],
  ["key-unverified", { text: "이 PC에서 키 파일을 확인하지 못했어요.", action: "키 파일 경로 고치기" }],
  ["auth-rejected", { text: "서버가 이 로그인 정보를 받지 않았어요.", next: "사용자 이름과 서버에 등록한 키 또는 비밀번호를 확인해 주세요.", action: "로그인 정보 고치기" }],
  ["read-rejected", { text: "로그를 읽지 못했어요.", next: "sudo로 읽기를 켜거나 이 계정이 읽을 수 있는 로그를 골라 주세요.", action: "읽을 로그 고치기" }],
  ["log-permission-denied", { text: "SSH 계정에 시스템 로그를 읽을 권한이 없어요.",
    next: "서버에서 SSH 계정을 systemd-journal 그룹에 추가하거나 연결 설정에서 sudo로 읽기를 켜 주세요.", action: "연결 설정 열기" }],
  ["service-not-found", { text: "서비스를 찾지 못했어요.", next: "서버에 등록된 서비스 이름을 확인해 주세요.", action: "서비스 이름 고치기" }],
  ["container-not-found", { text: "컨테이너를 찾지 못했어요.", next: "서버에 등록된 컨테이너 이름을 확인해 주세요.", action: "컨테이너 이름 고치기" }],
  ["log-file-not-found", { text: "로그 파일을 찾지 못했어요.", next: "서버에 파일이 있는 경로를 확인해 주세요.", action: "파일 경로 고치기" }],
  ["log-target-unverified", { text: "서비스가 있는지 확인하지 못했어요.", next: "서버에서 서비스 확인 명령을 실행할 권한을 확인해 주세요.", action: "다시 시험" }],
  ["admission-blocked", { text: "연결을 시험하지 못했어요.", next: "이유를 확인하지 못했어요. 잠시 뒤 다시 시험해 주세요.", action: "다시 시험" }],
  ["hostkey-unverified", unverified], ["auth-unverified", unverified], ["probe-unverified", unverified],
  ["timeout", { text: "서버 연결 시험 시간이 다 됐어요.", action: "다시 시험" }],
  ["hostkey-timeout", { text: "서버가 값을 보내기 전에 시간이 다 됐어요.",
    next: "짧은 시간에 여러 번 시험하면 서버가 잠시 연결을 받지 않을 수 있어요. 1분쯤 뒤에 다시 시험해 주세요.", action: "다시 시험" }],
]);

const admissionCopy: Record<SshProbeAdmission, string> = {
  BUDGET_HARD: "예산 한도에 닿았어요.",
  BUDGET_UNSET: "예산을 아직 정하지 않았어요.",
  BUDGET_RESERVED: "진행 중인 실행까지 세면 예산 한도가 차요.",
  BUDGET_UNSETTLED: "진행 중인 실행의 사용량을 아직 셀 수 없어요.",
  BUDGET_UNKNOWN_USAGE: "확인하지 못한 사용량이 있어요.",
  BUDGET_UNPRICED: "비용을 확인하지 못한 사용량이 있어요.",
  ESTOP: "모두 멈춤 중이에요.",
  stopped: "프로젝트나 모니터링 에이전트가 멈춰 있어요. 프로젝트와 담당 설정을 확인해 주세요.",
};

export function keyPermissionCommand({ platform, path, username }: KeyFile): string | undefined {
  // ~/ 뒤가 / 로 시작하면 서버(resolve)는 홈이 아니라 드라이브 뿌리로 읽는다 - 다른 파일을 고치지 않게 명령을 내지 않는다(#466 리뷰).
  const homeKey = /^~\/(?!\/)[A-Za-z0-9_. /-]{1,390}$/.test(path);
  const winPath = platform === "win32" && homeKey ? "$HOME\\" + path.slice(2).replaceAll("/", "\\") : path;
  if (platform === "win32" && (winPath !== path || /^[A-Za-z]:[\\/][A-Za-z0-9_. /\\:-]{1,390}$/.test(path))) {
    // Use the account running PowerShell when the UI only has the remote SSH username.
    const localAccount = username && /^[\p{L}\p{N}_.@ \\-]+$/u.test(username)
      ? username : "$([System.Security.Principal.WindowsIdentity]::GetCurrent().Name)";
    // 권한 목록을 icacls 한 번으로 바꾼다(#466 리뷰 다섯 번): 상속 끊기 · 나만 읽기 · 나 아닌 계정에 직접 준 권한 지우기가 한 번에 적용돼
    // 중간 상태가 없다(먼저 지우다 내 권한을 잃거나 권한이 넓어지는 순간이 없음). Get-Acl 은 읽기만 - Windows PowerShell 5.1 · PowerShell 7 · 숨김 파일 같게.
    return `$p = "${winPath}"; $me = [System.Security.Principal.NTAccount]"${localAccount}"; $sid = $me.Translate([System.Security.Principal.SecurityIdentifier]); `
      + `$others = @((Get-Acl -LiteralPath $p).GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]) | `
      + `Where-Object { $_.IdentityReference -ne $sid } | ForEach-Object { "*$($_.IdentityReference.Value)" } | Select-Object -Unique); `
      + `icacls $p /inheritance:r /grant:r "$($me.Value):R" $(if ($others.Count) { @("/remove:g") + $others })`;
  }
  if ((platform === "darwin" || platform === "linux") && (/^\/[A-Za-z0-9_. /\\:-]{1,390}$/.test(path) || homeKey)) {
    const absolute = path.startsWith("~/") ? "$HOME" + path.slice(1) : path.replaceAll("\\", "\\\\");
    return `chmod 600 "${absolute}"`;
  }
}

export function sshFailureCopy(reason: string, admission?: SshProbeAdmission, keyFile?: KeyFile): Copy | undefined {
  if (reason === "admission-blocked" && admission && Object.hasOwn(admissionCopy, admission)) {
    return { text: "연결을 시험하지 못했어요.", next: admissionCopy[admission], action: "다시 시험", link: nextSteps(admission, null)[0] };
  }
  const copy = sshCopy.get(reason === "dns-failed" ? "resolve-failed" : reason);
  if (copy && reason === "key-permissions" && keyFile) {
    const command = keyPermissionCommand(keyFile);
    if (command) return { ...copy, command, next: keyFile.platform === "win32" ? "이 PC의 PowerShell 에서 명령을 실행하고 다시 시험해 주세요." : "이 PC의 터미널에서 명령을 실행하고 다시 시험해 주세요." };
  }
  return copy;
}

function rowState(step: Step): ConnectStepRow["state"] {
  if (step.state === "ok") return "ok";
  if (step.state === "skipped") return "skip";
  return step.step === "hostkey" && step.reason === "host-unconfirmed" ? "need" : "fail";
}

const skipped = "앞 단계가 막혀서 하지 않았어요.";
export function sshStepRows(steps: readonly SshProbeStep[], port?: number, keyFile?: KeyFile): ConnectStepRow<SshProbeStep>[] {
  return steps.map(step => {
    const state = rowState(step);
    const label = step.step === "tcp" && port !== undefined ? `${port}번 포트` : sshLabels[step.step];
    const copy = state === "ok" ? { text: sshSuccess[step.step] }
      : state === "skip" ? { text: step.reason === "read-not-requested" ? "읽을 로그를 고르면 시험해요."
        : step.reason === "host-unconfirmed" ? "서버를 확인하면 시험해요." : skipped }
        : step.state === "unknown" && step.reason !== "log-target-unverified" ? unverified : sshFailureCopy(step.reason, step.admission, keyFile) ?? unverified;
    return { step: step.step, label, state, ms: step.ms, problemNext: step.problemNext,
      ...(step.hostKey ? { hostKey: step.hostKey } : {}), ...copy };
  });
}

const jenkinsLabels = { reach: "Jenkins에 닿기", auth: "로그인", job: "job 찾기", parameters: "매개변수 읽기" };
const jenkinsSuccess = { reach: "응답했어요.", auth: "Jenkins에 로그인했어요.", job: "job을 찾았어요.", parameters: "job에서 매개변수를 읽었어요." };
const jenkinsCopy: Partial<Record<JenkinsVerifyStep["reason"], Copy>> = {
  unreachable: { text: "Jenkins에 닿지 않았어요.", next: "Jenkins 주소와 연결 방식을 확인해 주세요.", action: "주소 고치기" },
  "credentials-missing": { text: "Jenkins 로그인 정보를 읽지 못했어요.", action: "로그인 정보 확인" },
  "auth-rejected": { text: "Jenkins가 이 토큰을 받지 않았어요.", next: "토큰을 만든 계정인지 확인해 주세요.", action: "토큰 다시 넣기" },
  "job-not-found": { text: "이 job을 찾지 못했어요.", next: "job 주소를 다시 복사해 주세요.", action: "job 주소 고치기" },
  "required-parameters-missing": { text: "job에 필수 매개변수가 없어요.", next: "job 설정에서 필요한 문자열 매개변수를 만들어 주세요." },
};

export function jenkinsStepRows(steps: readonly JenkinsVerifyStep[]): ConnectStepRow<JenkinsVerifyStep>[] {
  return steps.map(step => {
    const state = rowState(step);
    const copy = state === "ok" ? { text: jenkinsSuccess[step.step] } : state === "skip" ? { text: skipped } : jenkinsCopy[step.reason] ?? unverified;
    return { step: step.step, label: jenkinsLabels[step.step], state, ms: step.ms, ...copy };
  });
}
