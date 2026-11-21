export function deploymentStatus(labels) {
  const states = new Set();
  for (const label of labels) {
    if (label === "빌드 성공 · 앱 자료 확인" || label === "빌드 성공 · 앱은 확인 안 함") states.add("succeeded");
    if (["실패", "중단", "보류", "결과 모름", "모름 · 재전송하지 않음", "빌드 성공 · 앱 확인 못 함"].includes(label)) states.add("failed");
    if (["요청 준비", "대기", "실행 중", "빌드 성공 · 앱 확인 대기"].includes(label)) states.add("pending");
  }
  return states.size === 1 ? [...states][0] : null;
}

// Serialized into the measurement page. Treat only a visible deployment status
// strip as evidence, and require a result that appeared after this click.
export async function measureClick(ref, want, readStatus = null) {
  const el = document.querySelector('[data-uat-ref="' + ref + '"]');
  if (!el || !document.body || (!want && !readStatus)) return { error: "단추나 결과 글을 확인하지 못함" };
  const card = readStatus ? window.location.hash.split("?")[0] : null;
  if (readStatus && !/^#\/approvals\/[^/#]+$/.test(card)) return { error: "배포 결과를 읽을 승인 카드를 확인하지 못함" };
  const occurrences = () => document.body.innerText.split(want).length - 1;
  const deployment = () => readStatus(Array.from(document.querySelectorAll("main [role=status] span"), (span) =>
    span.getClientRects().length > 0 && (span.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true)
      ? span.innerText.trim() : ""));
  const before = readStatus ? 0 : occurrences();
  if (readStatus && deployment() === "succeeded") return { error: "이미 보이는 배포 성공을 새 요청으로 잴 수 없음" };
  const t0 = performance.now();
  el.click();
  let busyEnd = null, textAt = null, sawBusy = false;
  while (performance.now() - t0 < 26000) {
    await new Promise((r) => setTimeout(r, 40));
    if (card !== null && window.location.hash.split("?")[0] !== card) return { error: "배포 결과 화면이 바뀜" };
    const now = performance.now() - t0;
    const busy = !!document.querySelector("button[aria-busy=true]");
    if (busy) sawBusy = true;
    if (sawBusy && !busy && busyEnd === null) busyEnd = now;
    const state = readStatus ? deployment() : null;
    if (state === "failed") return { error: "배포 성공을 확인하지 못함", deployment: state };
    const completed = readStatus ? state === "succeeded" : occurrences() > before;
    if (textAt === null && completed) textAt = now;
    const q = window.__uat?.quiet?.();
    if (textAt !== null && (!readStatus || completed) && q && q.inflight === 0 && q.since >= 400 && now > 800 && !busy) {
      return { busyEnd, textAt, idle: Math.max(0, q.lastMut - t0), sawBusy, deployment: state };
    }
  }
  return { busyEnd, textAt, idle: null, sawBusy, timeout: true };
}

export function actionMeasurement(response, requireDeployment = false) {
  let sample;
  try { sample = JSON.parse(response.out); } catch { /* No browser sample. */ }
  const ms = (value) => Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  const timeout = sample?.timeout === true;
  const idleMs = ms(sample?.idle);
  const textMs = ms(sample?.textAt);
  let error;
  if (!response.ok) error = response.err.slice(0, 200) || "드라이버 응답 실패";
  else if (timeout) error = "완료 대기 26초 초과";
  else if (sample?.error) error = sample.error;
  else if (requireDeployment && sample?.deployment !== "succeeded") error = "배포 성공을 확인하지 못함";
  else if (textMs === null) error = "기대한 결과 글을 읽지 못함";
  else if (idleMs === null) error = "완료 시각을 읽지 못함";
  return {
    ok: error === undefined,
    busyEndMs: ms(sample?.busyEnd),
    textMs,
    idleMs,
    timeout,
    error,
  };
}
