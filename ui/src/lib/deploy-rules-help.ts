export const PARAM_RULES_HELP = [
  "값마다 규칙을 하나 정해요. fixed 는 값 고정, enum 은 고르기, string 은 글(최대 길이), integer 는 수(최소 · 최대)예요.",
  "ORBIT_DEPLOYMENT_ID와 ORBIT_COMMIT은 자동으로 붙어요.",
] as const;

export const PARAM_RULES_EXAMPLE = '{"REGION":{"kind":"fixed","value":"ap-northeast-2"},"COLOR":{"kind":"enum","values":["blue","green"]},"NOTE":{"kind":"string","max":80},"COUNT":{"kind":"integer","min":1,"max":5}}';
