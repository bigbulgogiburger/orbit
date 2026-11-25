// 화면 하네스용 붙여 넣기 부품 대역(ORB-431). 붙여 넣기·칸 이동 동작은 orb431-paste-ui 시험이 진짜 부품으로 확인한다.
// 여기서는 양식이 원래 그리던 입력칸을 그대로 그리게만 한다.
export const connectPasteMock = {
  useConnectPaste: () => ({ bind: () => ({}), guard: () => false, edit() {}, reset() {}, undo() {}, preview: null }),
  ConnectPastePreview: () => null,
  ConnectPasteInput: ({ input }: { input: unknown }) => input,
};
