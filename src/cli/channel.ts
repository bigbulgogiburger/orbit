// orbit channel — 알림 창구(telegram·slack·webhook)를 터미널에서 본다·더한다·켜고 끈다·시험한다. 웹과 같은 함수·같은 규칙.
// 비밀은 값이 아니라 환경변수 이름(--secret-env ORBIT_…)만 받는다. 터미널 사용자는 이 PC 의 주인이다(웹의 전체 owner 와 같은 자리).
import { userInfo } from "node:os";
import { OrbitError } from "../core/errors.ts";
import { openApp } from "../daemon/daemon.ts";
import { testChannel } from "../gateway/deliver.ts";
import { CHANNEL_KINDS, type Channel, attentionToday, channelPlainHttp, createChannel, deleteChannel, getChannel, listChannels, secretPresent, updateChannel } from "../gateway/store.ts";
import { EXIT, type Io, UsageError, oneLine, parseArgs, str } from "./common.ts";
import { registerCommand } from "./registry.ts";

const USAGE = `  orbit channel list [--json]                     알림 채널 목록(종류·켜짐·오늘 비긴급 N/상한)
  orbit channel add <이름> --kind telegram|slack|webhook [--url 주소] [--chat 대화방id] [--api-base 주소] [--secret-env ORBIT_이름] [--cap N] [--allow-plain-http]
  orbit channel plain-http <id> --on|--off        이 PC 밖 평문 http 주소로 보내기 허용(폐쇄망 등 꼭 필요할 때만 - 토큰·내용이 암호화 없이 나간다)
  orbit channel enable|disable|remove|test <id>   켜기·끄기·지우기·시험 발송(비밀은 --secret-env 의 환경변수에서)
  orbit channel allow <id> --telegram-user <숫자> --person <사람id>   메신저 사용자 = Orbit 사람(보류 버튼을 받을 사람)
  orbit channel disallow <id> --telegram-user <숫자>`;

const SUBS = ["list", "add", "enable", "disable", "remove", "test", "allow", "disallow", "plain-http"] as const;

/** 평문 http 상태 → 목록 꼬리 글(https·이 PC 안은 아무것도 안 붙인다). */
const PLAIN_TEXT: Readonly<Record<string, string>> = { allowed: " ⚠ 평문 http(허용됨 - 암호화 없이 나감)", blocked: " ✕ 평문 http 막힘(보내지 않음 - https 로 바꾸거나 plain-http --on)" };

function actorOf(): string {
  try {
    return `cli:${userInfo().username}`;
  } catch {
    return "cli";
  }
}

function line(app: Parameters<typeof attentionToday>[0], ch: Channel): string {
  const t = attentionToday(app, ch);
  const secret = ch.secretEnv === null ? "" : ` 비밀 ${ch.secretEnv}(${secretPresent(app, ch) ? "있음" : "없음"})`;
  return `${ch.id}  ${ch.name}  [${ch.kind}·${ch.enabled ? "켜짐" : "꺼짐"}] 오늘 ${t.nonUrgentSent}/${t.cap}${t.queued > 0 ? ` 묶음 대기 ${t.queued}` : ""}${secret}${PLAIN_TEXT[channelPlainHttp(app, ch) ?? ""] ?? ""}`;
}

async function channelMain(sub: string | undefined, rest: readonly string[], io: Io, home: string): Promise<number> {
  if (sub === undefined || !(SUBS as readonly string[]).includes(sub)) throw new UsageError(`모르는 명령: channel ${sub ?? ""}`.trim());
  const p = parseArgs(rest, { values: ["kind", "url", "chat", "api-base", "secret-env", "cap", "telegram-user", "person"], bools: ["json", "allow-plain-http", "on", "off"], maxPos: 1 });
  const json = p.flags.json === true;
  const show = (value: unknown, text: string): void => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
  const need = (what: string): string => {
    const v = p.pos[0];
    if (v === undefined) throw new UsageError(`${what} 를 알려 주세요`);
    return v;
  };
  const actor = actorOf();
  const app = openApp(home, io.env);
  try {
    switch (sub) {
      case "list": {
        const xs = listChannels(app);
        show({ channels: xs }, xs.length === 0 ? "알림 채널이 없다 - 웹은 늘 켜져 있다. 메신저·webhook 은 orbit channel add" : xs.map((c) => line(app, c)).join("\n"));
        return EXIT.ok;
      }
      case "add": {
        const kind = str(p.flags.kind);
        if (kind === undefined || !(CHANNEL_KINDS as readonly string[]).includes(kind)) throw new UsageError(`--kind 는 ${CHANNEL_KINDS.join("·")}`);
        const config: Record<string, unknown> = {};
        if (str(p.flags.url) !== undefined) config.url = str(p.flags.url);
        if (str(p.flags.chat) !== undefined) config.chatId = str(p.flags.chat);
        if (str(p.flags["api-base"]) !== undefined) config.apiBase = str(p.flags["api-base"]);
        if (str(p.flags.cap) !== undefined) config.dailyCap = str(p.flags.cap);
        if (p.flags["allow-plain-http"] === true) config.allowPlainHttp = true;
        const ch = createChannel(app, { kind, name: need("이름"), config, secretEnv: str(p.flags["secret-env"]) }, actor);
        show({ channel: ch }, `추가했다(꺼짐): ${ch.id} ${ch.name} - 켜려면 orbit channel enable ${ch.id}`);
        return EXIT.ok;
      }
      case "enable":
      case "disable": {
        const ch = updateChannel(app, need("알림 채널 id"), { enabled: sub === "enable" }, actor);
        show({ channel: ch }, `${ch.name}: ${ch.enabled ? "켜짐" : "꺼짐"}`);
        return EXIT.ok;
      }
      case "remove": {
        const id = need("알림 채널 id");
        deleteChannel(app, id, actor);
        show({ ok: true }, `지웠다: ${id}`);
        return EXIT.ok;
      }
      case "test": {
        const r = await testChannel(app, need("알림 채널 id"), actor);
        show({ result: r }, `${r.status}: ${oneLine(r.detail)}`);
        return r.status === "sent" ? EXIT.ok : EXIT.notPass;
      }
      case "plain-http": {
        const on = p.flags.on === true;
        if (on === (p.flags.off === true)) throw new UsageError("--on 또는 --off 하나를 알려 주세요");
        const ch = updateChannel(app, need("알림 채널 id"), { config: { allowPlainHttp: on } }, actor);
        show({ channel: ch }, `${ch.name}: 평문 http ${on ? "허용(암호화 없이 나간다)" : "허용 안 함"}${PLAIN_TEXT[channelPlainHttp(app, ch) ?? ""] ?? ""}`);
        return EXIT.ok;
      }
      case "allow":
      case "disallow": {
        const cur = getChannel(app, need("알림 채널 id"));
        const uid = str(p.flags["telegram-user"]);
        if (uid === undefined) throw new UsageError("--telegram-user 를 알려 주세요");
        const others = cur.allowList.filter((e) => e.telegramUserId !== uid);
        let next = others;
        if (sub === "allow") {
          const person = str(p.flags.person);
          if (person === undefined) throw new UsageError("--person 을 알려 주세요");
          next = [...others, { telegramUserId: uid, personId: person }];
        }
        const ch = updateChannel(app, cur.id, { allowList: next }, actor);
        show({ channel: ch }, `${ch.name}: 허용 사용자 ${ch.allowList.length}명`);
        return EXIT.ok;
      }
    }
    throw new UsageError(`모르는 명령: channel ${sub}`);
  } catch (e) {
    if (e instanceof OrbitError) {
      io.err(`거절됨(${e.code}): ${e.message}\n`);
      return e.code === "BAD_INPUT" || e.code === "NOT_FOUND" || e.code === "UNAVAILABLE" ? EXIT.refused : EXIT.notPass;
    }
    throw e;
  } finally {
    app.db.close();
  }
}

registerCommand("channel", { usage: USAGE, run: channelMain });
