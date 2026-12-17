import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  /** What to show in place of the studio; `reset` mounts a fresh one. */
  fallback: (message: string, reset: () => void) => ReactNode;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Contains a failure in the lazily loaded studio (a chunk that did not load, a render error) to the Stream surface, so
 * it never reaches the application's last-resort boundary and takes LumaCast's own output with it.
 */
export class StreamBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[StreamBoundary]', error, info.componentStack);
  }

  private reset = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    return error ? this.props.fallback(error.message || 'Stream stopped unexpectedly.', this.reset) : this.props.children;
  }
}
