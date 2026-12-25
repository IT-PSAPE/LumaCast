/** Public API for the automation feature. */
export { AutomationProvider, useAutomation, useAutomationRun, useAutomationRunLookup } from './automation-context';
export { AutomationTriggers } from './automation-triggers';
export { AutomationBinPanel } from './automation-bin-panel';
export { SlideAutomationMenu } from './slide-automation-menu';
export { SlideBindingsBadge } from './slide-bindings-badge';
export { SlideBindingsMenu } from './slide-bindings-menu';
export { CueIcon } from './cue-icons';
export { useCueContext } from './use-cue-context';
export { FlowThumbnail } from './flow-thumbnail';
export {
  FLOW_CARD_WIDTH,
  FLOW_LABEL_HEIGHT,
  FLOW_TRIGGER_WIDTH,
  flowMarks,
  isLineTravelled,
  layoutFlow,
  linePath,
  pathKey,
  stepKey,
  type FlowMark,
  type FlowNode,
} from './flow-layout';
