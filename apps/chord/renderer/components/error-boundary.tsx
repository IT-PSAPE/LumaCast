// Render-failure containment. The document lives in the store, outside every
// React subtree, so a region that throws while rendering can be unmounted and
// remounted ("Reload view") without losing a single edit, and autosave keeps
// running underneath. One boundary guards each workspace region so a failure
// in the preview or inspector leaves the timeline (and the work) usable; the
// root boundary is the last resort for everything else.
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@lumacast/ui';

export interface ErrorBoundaryProps {
  /** Human name of the guarded region, e.g. "Inspector". */
  region: string;
  /** `root` fills the window and also offers a full window reload. */
  variant?: 'region' | 'root';
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[renderer] ${this.props.region} failed to render`, error, info.componentStack);
  }

  private readonly reloadView = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const { region, variant = 'region' } = this.props;
    return (
      <div
        role="alert"
        data-ui-region="error-boundary"
        className={variant === 'root'
          ? 'flex h-full flex-col items-center justify-center gap-3 bg-primary p-6 text-center text-primary'
          : 'flex size-full min-h-0 flex-col items-center justify-center gap-2 overflow-hidden bg-primary p-4 text-center text-primary'}
      >
        <p className="text-label-md">{`${region} stopped working`}</p>
        <p className="text-body-sm max-w-md text-secondary">
          Your project is unchanged and autosave is still running.
        </p>
        <div className="flex gap-2">
          <Button variant="primary" onClick={this.reloadView}>Reload view</Button>
          {variant === 'root' ? <Button onClick={() => window.location.reload()}>Restart window</Button> : null}
        </div>
      </div>
    );
  }
}
