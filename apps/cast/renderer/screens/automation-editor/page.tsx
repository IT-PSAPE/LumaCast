import { AutomationEditorScreenProvider } from './screen-context';
import { AutomationEditorScreenContent } from './screen-content';

export function AutomationEditorScreen() {
  return (
    <AutomationEditorScreenProvider>
      <AutomationEditorScreenContent />
    </AutomationEditorScreenProvider>
  );
}
