// UAT 레인 공통 머리말 - uat-aside.sh 가 레인 스크립트 앞에 붙인다.
// login(daemon, person): 로그인 중계로 들어간다(링크 값은 찍지 않는다) · shot(page, name): 스크린샷을 RUN/shots/<name>.png 로 · errs(page)/readErrs(page): 콘솔 오류 수집 · hash(page): 해시 길만
const UAT = {
  // 기본은 '고정 세션'(/stable) - 동시에 도는 레인들이 서로 세션을 갈아엎지 않는다. 로그인 화면·새 링크 자체를 재는 TC 만 fresh=true(/login, 매번 새 세션).
  async login(daemon = 'e2e', person, { fresh = false } = {}) {
    const t = await openTab('http://127.0.0.1:4899/' + (fresh ? 'login/' : 'stable/') + daemon + (person ? '/' + encodeURIComponent(person) : ''));
    await UAT.errs(t);
    return t;
  },
  async shot(p, name, opts = {}) {
    const b = await p.screenshot(opts);
    console.log('@@SHOT ' + String(name).replace(/[^\w.-]/g, '_') + ' ' + b.toString('base64') + ' @@END');
  },
  async errs(p) {
    await p.evaluate(() => { if (!window.__errs) { window.__errs = []; addEventListener('error', (e) => window.__errs.push(String(e.message))); addEventListener('unhandledrejection', (e) => window.__errs.push(String(e.reason))); } }).catch(() => {});
  },
  async readErrs(p) { return p.evaluate(() => window.__errs ?? null).catch(() => null); },
  hash(p) { try { return new URL(p.url()).hash || '#/'; } catch { return '?'; } },
  async go(p, hash) { await p.evaluate((h) => { location.hash = h; }, hash); await sleep(600); },
  async dark(p, on = true) { await p.evaluate((d) => { document.documentElement.classList.toggle('dark', d); }, on); },
};
