import React from 'react';
import ReactDOM from 'react-dom/client';
import { OverlayStackProvider } from '@lumacast/ui';
import { App } from './App';
import '@lumacast/stream-studio/styles.css';
import './style.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <OverlayStackProvider>
      <App />
    </OverlayStackProvider>
  </React.StrictMode>,
);
