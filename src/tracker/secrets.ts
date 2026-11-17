// 트래커별 비밀 경계. DB 에는 ref 만, 금고 실패의 원문·값은 어떤 응답에도 싣지 않는다.
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { one, run } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { outputMasker } from "../runner/secrets.ts";
import { getTracker } from "./tracker.ts";
import type { Tracker } from "./tracker.ts";

export type SecretField = "token" | "email";
export const secretRef = (id: string, field: SecretField): string => `tracker/${id}/${field}`;

/** 표시 때는 ref 가 가리키는 실제 항목도 칸마다 확인한다. 읽지 못하면 없음이 아니라 null(확인 불가) — 금고 고장은 상태 API 로 설명한다. */
export async function trackerSecretPresence(app: App, t: Tracker): Promise<Tracker> {
  if (t.auth !== "token") return t;
  const present = async (field: SecretField): Promise<boolean | null> => {
    try { return await storedSecret(app, t.id, field) !== null; } catch { return null; }
  };
  return { ...t, tokenPresent: await present("token"), emailPresent: t.kind === "jira" ? await present("email") : false };
}
const queues = new WeakMap<App, Map<string, Promise<unknown>>>();
export async function withTrackerSecrets<T>(app: App, id: string, action: () => Promise<T>): Promise<T> {
  const map = queues.get(app) ?? new Map<string, Promise<unknown>>();
  queues.set(app, map);
  const previous = map.get(id) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(action);
  map.set(id, next);
  try { return await next; } finally { if (map.get(id) === next) map.delete(id); }
}
function fieldOf(app: App, id: string, field: unknown): SecretField {
  const t = getTracker(app, id);
  if (t.auth !== "token") throw new OrbitError("BAD_INPUT", "이 트래커는 토큰 입력 방식을 쓰지 않아요");
  if (field !== "token" && !(field === "email" && t.kind === "jira")) throw new OrbitError("BAD_INPUT", "비밀 칸은 token 또는 Jira 의 email 만 써요");
  return field as SecretField;
}
export async function storedSecret(app: App, id: string, field: SecretField): Promise<string | null> {
  const col = field === "token" ? "token_ref" : "email_ref";
  const ref = one<Record<string, string | null>>(app.db, `SELECT ${col} FROM trackers WHERE id = ?`, id)?.[col];
  if (!ref) return null;
  if (ref !== secretRef(id, field)) throw new OrbitError("UNAVAILABLE", "시크릿 저장소 참조가 이 트래커와 맞지 않아요");
  try { return await app.vault.get(ref); } catch { throw new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소를 읽지 못했어요 - 시크릿 저장소 상태 또는 환경변수 이름 방식을 확인하세요"); }
}
export async function setTrackerSecret(app: App, id: string, field: unknown, value: unknown, actor: string): Promise<{ field: SecretField; present: true }> {
  return withTrackerSecrets(app, id, async () => {
    const f = fieldOf(app, id, field);
    if (typeof value !== "string" || value.length < 4 || Buffer.byteLength(value) > 16_384 || /[\s\u0000-\u001f\u007f]/.test(value)
      || f === "email" && (value.length > 320 || !/^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(value)))
      throw new OrbitError("BAD_INPUT", "비밀 값의 형식을 확인하세요(4자 이상, 공백 없음, 토큰 16KB 이하·이메일 320자 이하)");
    if (outputMasker([value])(JSON.stringify(getTracker(app, id))) !== JSON.stringify(getTracker(app, id)))
      throw new OrbitError("BAD_INPUT", "인증 값이 트래커 설정에 들어 있어요 - 설정에서 먼저 빼 주세요");
    if (!(await app.vault.status()).ok) throw new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소를 쓸 수 없어요 - 환경변수 이름 방식(GitHub 은 gh 로그인)을 사용하세요");
    try { await app.vault.set(secretRef(id, f), value); }
    catch { throw new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소에 저장하지 못했어요 - 환경변수 이름 방식(GitHub 은 gh 로그인)을 사용하세요"); }
    const col = f === "token" ? "token_ref" : "email_ref";
    try {
      run(app.db, `UPDATE trackers SET ${col} = ?, updated_at = ?, version = version + 1 WHERE id = ?`, secretRef(id, f), app.now().toISOString(), id);
    } catch {
      // DB 에 ref 가 없으면 이번에 쓴 값을 남기지 않는다. 이미 있던 값은 같은 ref 로 계속 접근할 수 있다.
      if (!one<Record<string, unknown>>(app.db, `SELECT ${col} FROM trackers WHERE id = ? AND ${col} IS NOT NULL`, id)) {
        try { await app.vault.delete(secretRef(id, f)); } catch { audit(app, actor, "tracker.secret.remaining", id, { field: f }); }
      }
      throw new OrbitError("UNAVAILABLE", "시크릿 저장소 참조를 저장하지 못했어요");
    }
    audit(app, actor, "tracker.secret.set", id, { field: f });
    app.bus.emit("tracker", { id });
    return { field: f, present: true };
  });
}
export async function clearTrackerSecret(app: App, id: string, field: unknown, actor: string): Promise<{ field: SecretField; present: false }> {
  return withTrackerSecrets(app, id, async () => {
    const f = fieldOf(app, id, field);
    try { await app.vault.delete(secretRef(id, f)); }
    catch { throw new OrbitError("UNAVAILABLE", "시크릿 저장소에서 지우지 못했어요 - 저장 표시는 그대로 둬요"); }
    const col = f === "token" ? "token_ref" : "email_ref";
    run(app.db, `UPDATE trackers SET ${col} = NULL, updated_at = ?, version = version + 1 WHERE id = ?`, app.now().toISOString(), id);
    audit(app, actor, "tracker.secret.clear", id, { field: f });
    app.bus.emit("tracker", { id });
    return { field: f, present: false };
  });
}
