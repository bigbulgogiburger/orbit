export function actionMeasurement(response) {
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
