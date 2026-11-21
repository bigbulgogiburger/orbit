export function assertHomeBuild(home, registered, requested) {
  if (registered?.build !== requested) {
    throw new Error(`${home} 홈 빌드는 ${registered?.build ?? "확인 못 함"}, 요청 빌드는 ${requested}입니다. 새 회차 이름을 쓰세요.`);
  }
  return registered;
}

export function homesToRegister(lanes, registry, build) {
  return lanes.filter(({ home }) => {
    if (!Object.hasOwn(registry, home)) return true;
    assertHomeBuild(home, registry[home], build);
    return false;
  });
}

export function freshDaemonPid(result, expectedUrl) {
  if (result.status !== 0) return null;
  try {
    const data = JSON.parse(result.stdout);
    return !data?.already && data?.url === expectedUrl && Number.isSafeInteger(data.pid) && data.pid > 0 ? data.pid : null;
  } catch {
    return null;
  }
}

export function assertPreparedDaemon(home, registered, requested, startedPid, status) {
  assertHomeBuild(home, registered, requested);
  if (!Number.isSafeInteger(startedPid) || startedPid <= 0 || status?.running !== true || status.pid !== startedPid || status.port !== registered.port) {
    throw new Error(`${home} 홈에서 요청 빌드로 띄운 데몬을 확인하지 못했습니다.`);
  }
}
