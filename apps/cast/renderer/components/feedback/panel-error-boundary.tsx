import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@lumacast/ui';

/** Dev-only: dispatch on `window` to render a region's fallback without a real throw. */
export const SIMULATE_PANEL_ERROR_EVENT = 'cast:simulate-panel-error';

interface Props {
  /** Human name of the region, e.g. "Property panel". Also the simulate-event target. */
  region: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
  /** Bumped on reload so the subtree remounts from scratch. */
  attempt: number;
}

/**
 * Contains a render error to one workbench region. Live output (the render
 * host, NDI publishing, playback state) lives outside every panel, so a failed
 * panel never touches what is on air; "Reload panel" remounts only this region.
 */
export class PanelErrorBoundary extends Component<Props, State> {
  state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[PanelErrorBoundary:${this.props.region}]`, error, info.componentStack);
  }

  componentDidMount(): void {
    if (import.meta.env.DEV) window.addEventListener(SIMULATE_PANEL_ERROR_EVENT, this.handleSimulate);
  }

  componentWillUnmount(): void {
    if (import.meta.env.DEV) window.removeEventListener(SIMULATE_PANEL_ERROR_EVENT, this.handleSimulate);
  }

  private handleSimulate = (event: Event): void => {
    const target = (event as CustomEvent<string | undefined>).detail;
    if (target === undefined || target === this.props.region) {
      this.setState({ error: new Error(`Simulated ${this.props.region} error`) });
    }
  };

  private handleReload = (): void => {
    this.setState((state) => ({ error: null, attempt: state.attempt + 1 }));
  };

  render(): ReactNode {
    const { error, attempt } = this.state;
    // Keying the fragment remounts the subtree after "Reload panel".
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>;

    return (
      <div
        role="alert"
        data-ui-region="panel-error"
        data-panel-region={this.props.region}
        className="flex h-full min-h-0 w-full items-center justify-center overflow-auto p-4 text-center"
      >
        <div className="flex max-w-xs flex-col items-center gap-2">
          <div className="text-label-sm font-semibold text-primary">This panel hit an error</div>
          <p className="text-body-sm text-secondary break-words">{this.props.region} stopped rendering. Live output is not affected.</p>
          <Button variant="primary" size="md" onClick={this.handleReload}>Reload panel</Button>
        </div>
      </div>
    );
  }
}
