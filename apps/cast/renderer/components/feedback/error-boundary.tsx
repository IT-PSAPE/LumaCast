import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { dismissLoadingScreen } from '@renderer/runtime/loading-screen';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * Last-resort boundary. Reload goes through main recovery (`reloadRenderer`),
 * which arms the one-shot recovered flag so the fresh renderer restores the
 * last live slide; outside Electron it falls back to a plain page reload.
 */
export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
    dismissLoadingScreen();
  }

  private handleReload = (): void => {
    if (castApi.reloadRenderer) castApi.reloadRenderer();
    else window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;

    return (
      <div role="alert" className="flex items-center justify-center h-full p-8 text-center">
        <div className="flex flex-col gap-4 max-w-md">
          <h2 className="text-label-md font-semibold text-primary">Something went wrong</h2>
          <p className="text-body-sm text-secondary">
            {this.state.error?.message ?? 'An unexpected error occurred.'}
          </p>
          <Button variant="primary" onClick={this.handleReload}>Reload</Button>
        </div>
      </div>
    );
  }
}
