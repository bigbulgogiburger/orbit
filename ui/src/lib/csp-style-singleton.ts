// react-style-singleton 대체(vite.config 의 alias) - 원본은 스타일 태그를 문서에 꽂아 CSP(style-src 'self')에 막힌다.
// 같은 세 함수를 생성자 스타일시트(document.adoptedStyleSheets)로 만든다. CSSOM 이라 인라인 스타일 규칙에 걸리지 않는다.
// 쓰는 곳: Radix Dialog·Sheet·Select·DropdownMenu 의 스크롤 잠금(react-remove-scroll-bar·react-remove-scroll).
import { useEffect } from "react";

export const stylesheetSingleton = () => {
  let counter = 0;
  let sheet: CSSStyleSheet | null = null;
  return {
    add(style: string) {
      if (counter === 0 && typeof document !== "undefined") {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(style);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }
      counter++;
    },
    remove() {
      counter--;
      if (counter === 0 && sheet !== null) {
        const s = sheet;
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== s);
        sheet = null;
      }
    },
  };
};

export const styleHookSingleton = () => {
  const sheet = stylesheetSingleton();
  return (styles: string, isDynamic?: boolean) => {
    useEffect(() => {
      sheet.add(styles);
      return () => sheet.remove();
      // 원본과 같이: dynamic 일 때만 글이 바뀌면 다시 단다.
    }, [styles && isDynamic]);
  };
};

export const styleSingleton = () => {
  const useStyle = styleHookSingleton();
  const Sheet = ({ styles, dynamic }: { styles: string; dynamic?: boolean }) => {
    useStyle(styles, dynamic);
    return null;
  };
  return Sheet;
};
