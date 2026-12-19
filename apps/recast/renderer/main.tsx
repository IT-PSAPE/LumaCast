import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfirmProvider, OverlayStackProvider, TooltipProvider } from '@lumacast/ui';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<StrictMode>
  <OverlayStackProvider>
    <TooltipProvider><ConfirmProvider><App /></ConfirmProvider></TooltipProvider>
  </OverlayStackProvider>
</StrictMode>);
