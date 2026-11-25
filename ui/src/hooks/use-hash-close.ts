// 대화상자를 연 채 해시 길이 바뀌면 닫는다 - 제어형은 onOpenChange(false), 비제어형은 돌려준 번호를 key 로 써서 다시 만든다.
import { useEffect, useState } from "react";

export function useHashClose(open: boolean | undefined, onOpenChange: ((open: boolean) => void) | undefined): number {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    // 제어형은 주인에게 닫기를 맡긴다 - 주인이 닫기를 보류하면(대화 중 묻기, ORB-251) key 를 올려 내용을 지우지 않는다.
    const close = () => {
      if (open === true) onOpenChange?.(false);
      else setEpoch((n) => n + 1);
    };
    window.addEventListener("hashchange", close);
    return () => window.removeEventListener("hashchange", close);
  }, [open, onOpenChange]);
  return epoch;
}
