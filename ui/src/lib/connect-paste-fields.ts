import {
  findHostFingerprints, parseJenkinsUrl, parseSshCommand, parseSshConfig, type PasteError, type SshFields,
} from "./paste-connect.ts";

export type PastePlan = { fields: Record<string, string>; notes: string[] };
export type PasteParser = (text: string) => PastePlan | null;

const rejected = ({ error }: PasteError): PastePlan => ({
  fields: {},
  notes: [error === "private-key" ? "키 내용은 여기에 붙이지 마세요." : "붙여 넣은 글이 너무 길어요. 필요한 부분만 붙여 넣어 주세요."],
});
const aliasWord = /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,199}$/;
const observeHost = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/;
const execHost = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const keyPath = /^(?:[A-Za-z]:[\\/]|\/)[A-Za-z0-9_. /\\:-]{1,390}$/;

export function sshPaste(text: string, mode: "observe" | "alias" | "exec", keyFile = false): PastePlan | null {
  const config = parseSshConfig(text);
  if (config && "error" in config) return rejected(config);
  const notes: string[] = [];
  let ssh: SshFields & { alias?: string };
  if (config) {
    notes.push(...config.unsupported.map(name => name + " 설정은 옮기지 않았어요."));
    if (config.hosts.length !== 1) {
      notes.push(config.hosts.length ? "Host가 여러 개예요. 쓸 Host 하나만 붙여 넣어 주세요." : "쓸 Host를 찾지 못했어요.");
      return { fields: {}, notes };
    }
    ssh = config.hosts[0]!;
  } else {
    const command = parseSshCommand(text);
    if (command && "error" in command) return rejected(command);
    if (!command) {
      const literal = text.trim();
      const pattern = mode === "alias" ? aliasWord : mode === "observe" ? observeHost : execHost;
      return pattern.test(literal) ? { fields: { [mode === "alias" ? "alias" : "host"]: literal }, notes } : null;
    }
    notes.push(...command.unsupported.map(name => name + " 설정은 옮기지 않았어요."));
    if (command.unknownOptions.length) notes.push(command.unknownOptions.join(", ") + " 옵션은 옮기지 않았어요.");
    ssh = command;
  }

  if (mode === "alias") {
    const alias = ssh.alias ?? ssh.host;
    if (!alias || !aliasWord.test(alias)) return { fields: {}, notes: [...notes, "이 PC의 SSH 설정에 있는 Host 별칭을 적어 주세요."] };
    if (!ssh.alias && (ssh.user || ssh.port || ssh.identityFile))
      notes.push("별칭 연결은 이 PC의 SSH 설정에 있는 사용자·포트·키를 써요.");
    return { fields: { alias }, notes };
  }

  const host = ssh.host ?? ssh.alias;
  if (!host || !(mode === "observe" ? observeHost : execHost).test(host))
    return { fields: {}, notes: [...notes, "이 양식에서 쓸 수 있는 서버 주소를 적어 주세요."] };
  const fields: Record<string, string> = { host };
  if (ssh.user) {
    if (mode === "exec" && ssh.user.length > 32) notes.push("사용자 이름은 32자까지 쓸 수 있어요.");
    else fields.user = ssh.user;
  }
  if (ssh.port !== undefined) fields.port = String(ssh.port);
  if (ssh.identityFile) {
    if (mode === "exec") notes.push("이 PC의 SSH 설정을 써요. 키 파일 경로는 실행 환경에 넣지 않아요. ~/.ssh/config에 이 Host를 넣어 두거나, 모니터링에서 서버를 붙인 뒤 여기서 골라 주세요.");
    else if (!keyFile) notes.push("고른 인증 방식을 유지했어요. 키 파일을 쓰려면 인증 방식을 바꿔 주세요.");
    else if (keyPath.test(ssh.identityFile)) fields.path = ssh.identityFile;
    else notes.push("키 파일은 이 PC의 절대 경로를 적어 주세요.");
  }
  return { fields, notes };
}

export function jenkinsPaste(text: string): PastePlan | null {
  const url = parseJenkinsUrl(text);
  if (!url) return null;
  if ("error" in url) return rejected(url);
  return {
    fields: { endpoint: url.endpoint, ...(url.job === undefined ? {} : { job: url.job }) },
    notes: url.removedCredentials ? ["주소에 든 로그인 정보는 지웠어요."] : [],
  };
}

export function fingerprintPaste(text: string): PastePlan | null {
  const found = findHostFingerprints(text);
  if (!found) return null;
  if ("error" in found) return rejected(found);
  const ed25519 = found.fingerprints.filter(value => value.algorithm === "ED25519");
  const fingerprint = ed25519.length === 1 ? ed25519[0]!.fingerprint :
    found.fingerprints.length === 1 && found.fingerprints[0]!.algorithm === null ? found.fingerprints[0]!.fingerprint : null;
  const notes: string[] = [];
  if (found.legacyMd5) notes.push("옛 형식의 지문이 있어요. SHA256 지문을 사용해 주세요.");
  if (!fingerprint) notes.push(ed25519.length > 1 ? "ED25519 지문이 여러 개예요. 대조할 지문 하나만 붙여 넣어 주세요." : "대조할 서버의 ED25519 지문을 붙여 넣어 주세요.");
  return { fields: fingerprint ? { fingerprint } : {}, notes };
}
