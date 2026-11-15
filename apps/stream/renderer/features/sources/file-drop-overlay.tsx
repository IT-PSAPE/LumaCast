import { Upload } from 'lucide-react';
import './file-drop-overlay.css';

export function FileDropOverlay({ sceneName }: { sceneName: string }) {
  return <div className="file-drop-overlay" data-testid="file-drop-overlay" aria-live="polite">
    <div className="file-drop-overlay__card">
      <Upload size={22} aria-hidden="true" />
      <div>
        <strong>Drop files to add sources</strong>
        <span data-testid="file-drop-scene-name">Adding to {sceneName}</span>
        <span>Images, video, audio, PDF, and PowerPoint</span>
      </div>
    </div>
  </div>;
}
