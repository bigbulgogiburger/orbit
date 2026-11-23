// 값은 OS 금고에만 둔다. 같은 이름의 저장·교체·삭제는 트래커 금고처럼 줄을 세운다.
import { randomBytes } from "node:crypto";
import { type App, developmentMode } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { one, run, tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { outputMasker } from "../runner/secrets.ts";
import { authOf, keyDestination } from "./auth.ts";
import { assertBrainUnused, deleteBrain, getBrain, nextBrainTimestamp, parseProfile, saveBrain, type BrainSaveOptions } from "./registry.ts";
import { keepDisplayedAddress } from "./address.ts";
import type { BrainProfile } from "./types.ts";

// 1. 금고 항목 하나는 한 번의 키 넣기가 한 번만 쓴다. 다른 넣기가 같은 이름에 쓰는 일은 없다.
// 2. brains.key_ref = R 인 행은 "R 을 예약한 순간의 목적지(keyDestination)와 지금 목적지가 같다".
//    목적지가 바뀌는 저장은 같은 tx 에서 key_ref 를 NULL 로 만든다.
// 3. 금고에서 지우는 것은 "내가 만든 ref / 같은 tx 에서 뗀 ref / 작업을 시작하며 행에서 읽어 둔 ref의 선행 삭제"뿐이다.
//    이름으로 '지금 것'을 지우는 코드는 없다.
//    행에서 ref를 떼는 것(NULL·다른 ref로 바꾸기)은 그 ref의 금고 삭제가 성공한 뒤에만 한다.
//    삭제를 확인하지 못하면 예약 ref를 유지해 나중에 그 항목을 다시 지울 수 있게 한다.
// 4. 행이 가리키지 않는 값 든 항목의 예외는 다른 연결과의 경합에 (죽음 또는 금고 삭제 실패)가 겹칠 때다.
//    경합 중 프로필 tx가 새로 분리한 ref의 사후 정리도 이 예외에 든다(dev-guide 수용 위험).
export const newBrainKeyRef = (name: string): string => `brain/${name}/api-key/${randomBytes(12).toString("hex")}`;
export function isBrainKeyRef(name: string, ref: string): boolean {
  const prefix = `brain/${name}/api-key/`;
  return typeof ref === "string" && ref.startsWith(prefix) && /^[0-9a-f]{24}$/.test(ref.slice(prefix.length));
}
const queues = new WeakMap<App, Map<string, Promise<unknown>>>();
export async function withBrainSecrets<T>(app: App, name: string, action: () => Promise<T>): Promise<T> {
  const map = queues.get(app) ?? new Map<string, Promise<unknown>>();
  queues.set(app, map);
  const next = (map.get(name) ?? Promise.resolve()).catch(() => {}).then(action);
  map.set(name, next);
  try { return await next; } finally { if (map.get(name) === next) map.delete(name); }
}
export async function storedBrainKey(app: App, name: string, ref: string): Promise<string | null> {
  if (!isBrainKeyRef(name, ref)) throw new OrbitError("UNAVAILABLE", "모델 키의 시크릿 저장소 참조가 모델과 맞지 않아요");
  try { return await app.vault.get(ref); }
  catch { throw new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소를 읽지 못했어요 - 시크릿 저장소 상태 또는 환경변수 이름 방식을 확인하세요"); }
}
export async function brainKeyPresence(app: App, name: string): Promise<boolean | null> {
  try {
    const ref = one<{ key_ref: string | null }>(app.db, "SELECT key_ref FROM brains WHERE name = ?", name)?.key_ref;
    return ref ? await storedBrainKey(app, name, ref) !== null : false;
  } catch { return null; }
}
type KeyRow = { profile: string; updated_at: string; key_ref: string | null };
function keyRow(app: App, name: string): KeyRow {
  const row = one<KeyRow>(app.db, "SELECT profile, updated_at, key_ref FROM brains WHERE name = ?", name);
  if (!row) throw new OrbitError("NOT_FOUND", "저장된 사용자 모델이 아니에요");
  return row;
}
async function eraseKey(app: App, name: string, ref: string, actor: string, required: boolean): Promise<boolean> {
  try { await app.vault.delete(ref); return true; }
  catch {
    audit(app, actor, "brain.secret.remaining", name, { ref });
    if (required) throw new OrbitError("UNAVAILABLE", "시크릿 저장소에서 API 키를 지우지 못했어요 - 설정과 저장 표시는 그대로 두었어요");
    return false;
  }
}
const keyConflict = (): OrbitError => new OrbitError("CONFLICT", "모델 설정이 그사이 바뀌었어요 - 키를 다시 넣어 주세요");
const keyUnavailable = (deleted = true): OrbitError => new OrbitError("UNAVAILABLE", deleted ? "OS 자격 증명 저장소에 키를 저장하지 못했어요 - 키를 다시 넣어 주세요" : "저장을 확인하지 못했어요 - 키가 시크릿 저장소에 남았을 수 있어요. 잠시 뒤 다시 넣거나 지워 주세요");
export async function setBrainKey(app: App, name: string, value: unknown, actor: string): Promise<{ present: true }> {
  return withBrainSecrets(app, name, async () => {
    const { p, row } = tx(app.db, () => ({ p: getBrain(app, name), row: keyRow(app, name) }));
    if (authOf(p).mode !== "vault-key" || p.unsupported) throw new OrbitError("BAD_INPUT", "API 키 넣기 방식을 먼저 골라 주세요");
    if (typeof value !== "string" || value.length < 8 || Buffer.byteLength(value) > 16_384 || /[\s\p{Cc}\p{Cf}]/u.test(value)) throw new OrbitError("BAD_INPUT", "API 키는 8자 이상·16KB 이하이며 공백·제어문자가 없어야 해요");
    if (value.startsWith("sk-ant-oat")) throw new OrbitError("BAD_INPUT", "구독 로그인 토큰은 받지 않아요 - API 키를 넣어 주세요");
    const settings = JSON.stringify(p);
    if (outputMasker([value])(settings) !== settings) throw new OrbitError("BAD_INPUT", "API 키가 모델 설정에 들어 있어요 - 설정에서 먼저 빼 주세요");
    try {
      if (!(await app.vault.status()).ok) throw new Error();
    } catch { throw new OrbitError("UNAVAILABLE", "OS 자격 증명 저장소에 저장하지 못했어요 - 환경변수 이름 방식을 사용하세요"); }
    if (row.key_ref) await eraseKey(app, name, row.key_ref, actor, true);
    const ref = newBrainKeyRef(name);
    let changed: number;
    try {
      changed = tx(app.db, () => {
        return run(app.db, "UPDATE brains SET key_ref = ?, updated_at = ? WHERE name = ? AND profile = ? AND updated_at = ?", ref, nextBrainTimestamp(app, row.updated_at), name, row.profile, row.updated_at);
      });
    } catch { throw keyUnavailable(); }
    if (changed === 0) throw keyConflict();
    try { await app.vault.set(ref, value); }
    catch {
      const deleted = await eraseKey(app, name, ref, actor, false);
      if (deleted) {
        try {
          tx(app.db, () => {
            const current = one<KeyRow>(app.db, "SELECT profile, updated_at, key_ref FROM brains WHERE name = ?", name);
            if (current?.key_ref === ref) {
              run(app.db, "UPDATE brains SET key_ref = NULL, updated_at = ? WHERE name = ? AND key_ref = ?", nextBrainTimestamp(app, current.updated_at), name, ref);
              audit(app, actor, "brain.secret.clear", name); app.bus.emit("brain", { id: name });
            }
          });
        } catch { /* 삭제는 끝났다. DB 갱신 실패 시 참조만 남고 값은 없어 닫힌다. */ }
      }
      throw keyUnavailable(deleted);
    }
    let stillOurs: boolean;
    try {
      stillOurs = tx(app.db, () => {
        if (one<{ key_ref: string | null }>(app.db, "SELECT key_ref FROM brains WHERE name = ?", name)?.key_ref !== ref) return false;
        audit(app, actor, "brain.secret.set", name); app.bus.emit("brain", { id: name }); return true;
      });
    } catch { const deleted = await eraseKey(app, name, ref, actor, false); throw keyUnavailable(deleted); }
    if (!stillOurs) { await eraseKey(app, name, ref, actor, false); throw keyConflict(); }
    return { present: true };
  });
}
export async function clearBrainKey(app: App, name: string, actor: string): Promise<{ present: false }> {
  return withBrainSecrets(app, name, async () => {
    const row = tx(app.db, () => { getBrain(app, name); return keyRow(app, name); });
    const ref = row.key_ref;
    if (ref === null) return { present: false };
    await eraseKey(app, name, ref, actor, true);
    const changed = tx(app.db, () => {
      const current = one<KeyRow>(app.db, "SELECT profile, updated_at, key_ref FROM brains WHERE name = ?", name);
      const n = run(app.db, "UPDATE brains SET key_ref = NULL, updated_at = ? WHERE name = ? AND key_ref = ?", nextBrainTimestamp(app, current?.updated_at ?? row.updated_at), name, ref);
      if (n === 1) { audit(app, actor, "brain.secret.clear", name); app.bus.emit("brain", { id: name }); }
      return n;
    });
    if (changed === 0) throw keyConflict();
    return { present: false };
  });
}
/** 선행 금고 삭제 실패는 저장을 막고, 경쟁으로 생긴 참조는 쓰기 트랜잭션에서 분리한다. */
export async function saveBrainWithSecrets(app: App, input: unknown, actor: string, opts: BrainSaveOptions = {}): Promise<BrainProfile> {
  const p = parseProfile(input);
  if (p.kind === "fake" && !developmentMode(app)) throw new OrbitError("BAD_INPUT", "시험용 모델은 개발 모드에서만 쓸 수 있어요");
  // 만들기만(createOnly, ORB-196 R2·R3): 키 정리 분기를 아예 타지 않는다 — 새 행에는 키가 없어 정리할 것이 없다. 기존 행 조회(before)·eraseKey·ref 갱신을
  // 부르지 않고 곧장 saveBrain 의 tx 안 원자적 만들기(존재 확인 + INSERT … ON CONFLICT DO NOTHING, 아니면 409)로 간다. 그래서 다른 프로세스가 사이에
  // 같은 이름 vault-key 두뇌와 키를 저장해도 그 키를 지우지 않는다 — 성공이든 409 든 금고 호출은 0번이다. 미리 검사에 기대는 분기는 두지 않는다.
  if (opts.createOnly) return withBrainSecrets(app, p.name, async () => saveBrain(app, input, actor, undefined, { createOnly: true }));
  return withBrainSecrets(app, p.name, async () => {
    const before = tx(app.db, () => {
      try { return { p: getBrain(app, p.name), row: keyRow(app, p.name) }; }
      catch (e) { if (e instanceof OrbitError && e.code === "NOT_FOUND") return undefined; throw e; }
    });
    let deleted: string | null = null;
    const next = opts.preserveDisplayedAddress ? keepDisplayedAddress(p, before?.p) : p;
    if (before?.row.key_ref && (authOf(next).mode !== "vault-key" || keyDestination(before.p) !== keyDestination(next))) {
      deleted = before.row.key_ref; await eraseKey(app, p.name, deleted, actor, true);
    }
    let detached: string | null = null;
    const saved = saveBrain(app, input, actor, ref => { detached = ref; }, opts);
    if (detached !== null && detached !== deleted) await eraseKey(app, p.name, detached, actor, false);
    return saved;
  });
}
export async function deleteBrainWithSecrets(app: App, name: string, actor: string): Promise<void> {
  return withBrainSecrets(app, name, async () => {
    const before = tx(app.db, () => {
      getBrain(app, name);
      const row = keyRow(app, name);
      assertBrainUnused(app, name);
      return row;
    });
    if (before.key_ref) await eraseKey(app, name, before.key_ref, actor, true);
    tx(app.db, () => {
      const current = one<KeyRow>(app.db, "SELECT profile, updated_at, key_ref FROM brains WHERE name = ?", name);
      if (!current || current.profile !== before.profile || current.updated_at !== before.updated_at) throw keyConflict();
      assertBrainUnused(app, name);
      if (current.key_ref) {
        run(app.db, "UPDATE brains SET key_ref = NULL, updated_at = ? WHERE name = ?", nextBrainTimestamp(app, current.updated_at), name);
        audit(app, actor, "brain.secret.clear", name);
      }
      deleteBrain(app, name, actor);
    });
  });
}
