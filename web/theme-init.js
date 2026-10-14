// 첫 그림 전에 테마를 정한다(깜빡임 방지). 인라인 스크립트는 CSP 가 막으므로 같은 출처 파일로 둔다.
(function () {
  var t = "system";
  try {
    var v = localStorage.getItem("orbit-theme");
    if (v === "light" || v === "dark") t = v;
  } catch (e) {
    /* 저장소를 못 써도 시스템 테마로 */
  }
  var dark = t === "dark" || (t === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
})();
