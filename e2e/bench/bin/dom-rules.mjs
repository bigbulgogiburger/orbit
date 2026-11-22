// Serialize this factory into the browser so measurement and unit tests use the same rules.
export function createDomRules() {
  const clean = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const joined = (parts = []) => parts.map(clean).filter(Boolean).join(" ");

  function elementName(element, allowHints = true) {
    return joined(element.labelledBy) || clean(element.ariaLabel) || joined(element.labels)
      || clean(element.text) || clean(element.title) || clean(element.buttonValue)
      || (allowHints ? clean(element.placeholder) || clean(element.name) : "");
  }

  function shown({ rect, style = {}, hidden, ancestors = [] }) {
    return rect.width > 0 && rect.height > 0 && !hidden && style.display !== "none"
      && !["hidden", "collapse"].includes(style.visibility) && Number(style.opacity ?? 1) > 0.02
      && !ancestors.some((e) => e.hidden || e.style?.display === "none" || (e.closedDetails && !e.inSummary));
  }

  function truncationKind(element) {
    if (!shown(element)) return null;
    const { style = {}, scrollWidth, clientWidth, scrollHeight, clientHeight } = element;
    const clippedX = ["hidden", "clip"].includes(style.overflowX) && scrollWidth > clientWidth + 1;
    const clippedY = style.webkitLineClamp && style.webkitLineClamp !== "none" && scrollHeight > clientHeight + 2;
    if (!clippedX && !clippedY) return null;
    return style.textOverflow === "ellipsis" || clippedY ? "말줄임" : "잘림";
  }

  function overlapPoint(rect, viewport, ancestors = []) {
    let left = Math.max(rect.left, viewport.left), right = Math.min(rect.right, viewport.right);
    let top = Math.max(rect.top, viewport.top), bottom = Math.min(rect.bottom, viewport.bottom);
    const clips = (overflow) => ["auto", "scroll", "hidden", "clip", "overlay"].includes(overflow);
    for (const ancestor of ancestors) {
      if (clips(ancestor.style.overflowX)) {
        left = Math.max(left, ancestor.rect.left);
        right = Math.min(right, ancestor.rect.right);
      }
      if (clips(ancestor.style.overflowY)) {
        top = Math.max(top, ancestor.rect.top);
        bottom = Math.min(bottom, ancestor.rect.bottom);
      }
    }
    return right > left && bottom > top ? { x: (left + right) / 2, y: (top + bottom) / 2 } : null;
  }

  return { elementName, shown, truncationKind, overlapPoint };
}

function createBrowserDom(rules) {
  function read(el, rect = el.getBoundingClientRect(), style = getComputedStyle(el)) {
    const ancestors = [];
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const closedDetails = parent.matches("details:not([open])");
      const hidden = parent.hasAttribute("hidden");
      if (!closedDetails && !hidden) continue;
      const summary = closedDetails && [...parent.children].find((child) => child.tagName === "SUMMARY");
      ancestors.push({ hidden, closedDetails, inSummary: !!summary && summary.contains(el) });
    }
    return { rect, style, ancestors, hidden: el.hasAttribute("hidden") };
  }

  const isShown = (el) => rules.shown(read(el));
  function nameOf(el, allowHints = true) {
    const attr = (key) => el.getAttribute(key);
    const referenced = (attr("aria-labelledby") ?? "").trim().split(/\s+/).filter(Boolean)
      .map((id) => el.ownerDocument.getElementById(id)).filter(Boolean);
    return rules.elementName({
      labelledBy: referenced.map((label) => label.innerText || label.textContent),
      ariaLabel: attr("aria-label"),
      labels: [...(el.labels ?? [])].map((label) => label.innerText),
      text: el.matches("input,select,textarea") ? "" : el.innerText,
      title: attr("title"),
      buttonValue: el.type === "submit" || el.type === "button" ? el.value : "",
      placeholder: attr("placeholder"),
      name: attr("name"),
    }, allowHints);
  }

  function truncation(el, rect, style) {
    return rules.truncationKind({
      ...read(el, rect, style), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
      scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
    });
  }

  function point(el, rect) {
    const ancestors = [];
    for (let parent = el.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const box = parent.getBoundingClientRect();
      const left = box.left + parent.clientLeft, top = box.top + parent.clientTop;
      ancestors.push({ style, rect: { left, top, right: left + parent.clientWidth, bottom: top + parent.clientHeight } });
    }
    return rules.overlapPoint(rect, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, ancestors);
  }

  return { isShown, nameOf, truncation, point };
}

export const browserDomSource = `(${createBrowserDom})((${createDomRules})())`;
