import { Component, type ErrorInfo, type ReactNode } from 'react';

/** Without this, React leaves an empty window behind when drawing fails. */
export class Crash extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const stack = error instanceof Error ? error.stack : '';
    this.setState((s) => ({ error: `${s.error}\n${stack}\n${info.componentStack}` }));
  }

  render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="start crash" role="alert">
        <h1>The window stopped working</h1>
        <p>Your recordings and finished exports are not affected.</p>
        <button className="main" onClick={() => location.reload()}>
          Reload
        </button>
        <pre>{this.state.error}</pre>
      </div>
    );
  }
}
