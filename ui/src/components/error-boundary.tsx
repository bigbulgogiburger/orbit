// 그리다 터진 오류가 화면 전체를 지우지 않게 — 그 칸만 오류 카드로 바꾼다(React 오류 경계는 클래스로만 만든다).
import { Component, type ReactNode } from "react";
import { ErrorState } from "@/components/common";

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) return <ErrorState error={this.state.error} onRetry={() => this.setState({ error: null })} />;
    return this.props.children;
  }
}
