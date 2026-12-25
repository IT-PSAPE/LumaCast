import { ConfirmProvider, DuotoneIcons, OverlayStackProvider, TooltipProvider } from '@lumacast/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './style.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DuotoneIcons>
      <OverlayStackProvider>
        <TooltipProvider>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </TooltipProvider>
      </OverlayStackProvider>
    </DuotoneIcons>
  </StrictMode>,
);
