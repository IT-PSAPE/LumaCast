import { createRoot } from 'react-dom/client';
import { OverlayStackProvider } from '@lumacast/ui';
import { MISSING_BRIDGE_MESSAGE } from './api';
import { ErrorBoundary } from './components/error-boundary';
import './theme.css';

// The shared palette switches on `[data-theme="dark"]`, and the App hook that
// keeps it in step with the OS only runs after the first render. Setting it
// here, before React mounts, means a dark-mode launch never paints a light
// first frame.
document.documentElement.setAttribute(
  'data-theme',
  window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
);

const container = document.getElementById('root');

if (container === null) {
  throw new Error('renderer root element not found');
}

const root = createRoot(container);

// The store and App are imported lazily: loading the store resolves the
// desktop bridge, and a production build with no bridge must reach the
// message below instead of dying while the module graph evaluates.
if (!window.lumachord && !import.meta.env.DEV) {
  root.render(
    <div role="alert" className="flex h-full items-center justify-center bg-primary p-6 text-center text-primary">
      {MISSING_BRIDGE_MESSAGE}
    </div>,
  );
} else {
  void import('./App').then(({ App }) => {
    root.render(
      <OverlayStackProvider>
        <ErrorBoundary region="LumaChord" variant="root">
          <App />
        </ErrorBoundary>
      </OverlayStackProvider>,
    );
  });
}
