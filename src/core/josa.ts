// 조사 고르기(ORB-293) - 이름·값 뒤의 '을/를·이/가·은/는·과/와·으로/로'를 끝 소리의 받침으로 고른다.
// 한글 끝 글자는 받침을 그대로, 영문·숫자로 끝나면 읽는 소리(Codex=코덱스·v5=오·origin=오리진·json=제이슨·고객사A=에이)로.
// 화면(ui/src/lib/plain.ts)에 같은 규칙이 한 벌 더 있다 - 화면은 서버 소스를 가져오지 않으므로, 두 쪽이 같은 답을 내는지 시험이 본다.

/** 받침 번호(0 = 없음, 8 = ㄹ) - 한글 음절의 (코드 − 가) % 28 과 같은 번호. */
const NONE = 0;
const G = 1; // ㄱ
const N = 4; // ㄴ
const L = 8; // ㄹ
const M = 16; // ㅁ
const B = 17; // ㅂ
const S = 19; // ㅅ
const NG = 21; // ㅇ

/** 숫자 끝 소리 - 영·일·이·삼·사·오·육·칠·팔·구. */
const DIGIT = [NG, L, NONE, M, NONE, NONE, G, L, L, NONE];
/** 알파벳 이름(대문자 줄임말·한 글자) - 엘·알 = ㄹ, 엠 = ㅁ, 엔 = ㄴ, 나머지는 받침 없음(에이·비·씨·…·엑스·제트). */
const LETTER: Readonly<Record<string, number>> = { l: L, r: L, m: M, n: N };
/** 받침 규칙에 안 맞는 자주 쓰는 낱말. */
const WORD: Readonly<Record<string, number>> = { hub: NONE, github: NONE, check: NONE, type: B };

/** 숫자 묶음 끝 소리 - 끝의 0 개수로 십·백·천·만·억·조. */
function numberFinal(digits: string): number {
  const t = digits.replace(/^0+(?=\d)/, "");
  if (/^0+$/.test(t)) return NG;
  const zeros = t.length - t.replace(/0+$/, "").length;
  if (zeros === 0) return DIGIT[Number(t.at(-1))]!;
  return zeros === 1 ? B : zeros === 2 ? G : zeros <= 7 ? N : zeros <= 11 ? G : NONE;
}

/** 영문 낱말 끝 소리. 대문자 셋 이하·한 글자는 알파벳 이름으로, 나머지는 끝 철자로. */
function wordFinal(word: string): number {
  if (word.length === 1 || (word.length <= 3 && word === word.toUpperCase())) return LETTER[word.at(-1)!.toLowerCase()] ?? NONE;
  const w = word.toLowerCase();
  for (const [k, v] of Object.entries(WORD)) if (w === k || w.endsWith(k)) return v;
  if (w.endsWith("ng")) return NG;
  const last = w.at(-1)!;
  const prev = w.at(-2) ?? "";
  if (last === "l") return L;
  if (last === "m") return M;
  if (last === "n") return N;
  if (last === "e") return prev === "l" ? L : prev === "m" ? M : prev === "n" ? N : NONE; // file·name·line
  if (!"kcpbt".includes(last)) return NONE; // d·s·x·r·g·f·h·v·w·y·z·모음 - lead·Codex·server·policy
  // 짧은 모음 + k·c·p·b·t 는 받침(mac·web·git·app·lock), 자음 뒤는 없음(task·help·test). 겹모음 뒤는 몇 꼴만 받침(book·group·out·keep).
  const stem = prev === last || (last === "k" && prev === "c") ? w.slice(0, -2) : w.slice(0, -1);
  const v1 = stem.at(-1) ?? "";
  if (!/[aeiouy]/.test(v1)) return NONE;
  if (/[aeiou]/.test(stem.at(-2) ?? "")) return /(ook|oup|out|eep)$/.test(w) ? (last === "k" ? G : last === "t" ? S : B) : NONE; // root·seat·loop
  return last === "k" || last === "c" ? G : last === "t" ? S : B;
}

/** 끝 소리의 받침 번호 - 한글·영문·숫자로 끝나지 않으면(빈 글·기호·이모지·한자) null(모름). 끝의 따옴표·괄호·별표·마침표는 건너뛴다. */
export function finalSound(text: string | null | undefined): number | null {
  const t = (text ?? "").replace(/[\s'"`’”)\]}」』>*.,!?:;~-]+$/u, "");
  const ch = t.at(-1);
  if (ch === undefined) return null;
  const c = ch.charCodeAt(0) - 0xac00;
  if (c >= 0 && c <= 11171) return c % 28;
  if (/[0-9]/.test(ch)) return numberFinal(/[0-9]+$/.exec(t)![0]);
  if (/[A-Za-z]/.test(ch)) return wordFinal(/[A-Za-z]+$/.exec(t)![0]);
  return null;
}

/** 받침이 있으면 withFinal(이·을·은·과), 없으면 without(가·를·는·와). 모르는 끝(기호·이모지)은 받침 없는 쪽. */
export function josa(word: string | null | undefined, withFinal: string, without: string): string {
  const f = finalSound(word);
  return f === null || f === NONE ? without : withFinal;
}

/** 받침이 없거나 ㄹ 이면 '로', 다른 받침이면 '으로'. 모르는 끝은 '로'. */
export function ro(word: string | null | undefined): string {
  const f = finalSound(word);
  return f === null || f === NONE || f === L ? "로" : "으로";
}
