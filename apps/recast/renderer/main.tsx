import { OverlayStackProvider, TooltipProvider } from '@lumacast/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(<StrictMode>
  <OverlayStackProvider><TooltipProvider><App /></TooltipProvider></OverlayStackProvider>
</StrictMode>);
