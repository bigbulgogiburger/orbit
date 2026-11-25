import * as React from "react"

const MOBILE_BREAKPOINT = 768

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}

const NARROW_BREAKPOINT = 1024

/** 태블릿 폭(1023px 이하) - 펼친 메뉴(16rem)가 본문을 반쯤 줄여 글이 글자 단위로 꺾이는 폭(UAT24 #11, 768px). 첫 그림부터 맞게 바로 읽는다. */
export function useIsNarrow() {
  const [isNarrow, setIsNarrow] = React.useState(() => typeof window !== "undefined" && window.innerWidth < NARROW_BREAKPOINT)

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${NARROW_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsNarrow(window.innerWidth < NARROW_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    setIsNarrow(window.innerWidth < NARROW_BREAKPOINT)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return isNarrow
}
