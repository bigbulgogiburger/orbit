// 파일별 요약은 시험 선언이 다른 모듈에 있어도 실행한 진입 파일을 알려 준다.
// Node는 test:fail과 test:summary를 같은 파일끼리 모아 보내고 마지막에 전체 요약을 보낸다.
export default async function* report(events) {
  const passed = [];
  const failures = [];
  let firstFailure;
  let summary;
  let incomplete = false;
  let failedOrCancelled = 0;

  for await (const { type, data } of events) {
    if (type === "test:fail" && data.todo === undefined) {
      const error = data.details.error;
      if (error.failureType === "testTimeoutFailure" || error.exitCode !== undefined) {
        // 시험 시간 초과나 파일 프로세스의 비정상 종료는 재시도 근거로 삼지 않는다.
        incomplete = true;
      }
      const cause = error.cause?.message;
      firstFailure ??= { test: data.name, error: (typeof cause === "string" ? cause : error.message).slice(0, 200) };
    }
    if (type !== "test:summary") continue;
    if (data.file === undefined) {
      summary = data;
      continue;
    }
    failedOrCancelled += data.counts.failed + data.counts.cancelled;
    if (data.success && !firstFailure) passed.push(data.file);
    else if (!data.success && firstFailure) failures.push({ file: data.file, ...firstFailure });
    else incomplete = true;
    firstFailure = undefined;
  }

  // 완료 요약 뒤까지 읽고, 파일별 실패·취소 건수가 전체 집계와 맞는지 확인한다.
  if (summary && !incomplete && !firstFailure && failedOrCancelled === summary.counts.failed + summary.counts.cancelled) {
    yield JSON.stringify({ success: summary.success, passed, failures });
  }
}
