// The canonical action id namespace and the metadata record shape. Split out
// of `action-registry.ts` so the per-domain metadata modules stay independent of
// the registry that assembles them. The id union is the key set of the four
// metadata tables, so an action is declared exactly once, in its table.
import type { ActionExecutionSite, ActionRiskClass } from './actions';
import type { CANVAS_ACTION_METADATA } from './action-metadata-canvas';
import type { EDITOR_ACTION_METADATA } from './action-metadata-editor';
import type { LIBRARY_ACTION_METADATA } from './action-metadata-library';
import type { SYSTEM_ACTION_METADATA } from './action-metadata-system';

export type ActionId =
  | keyof typeof LIBRARY_ACTION_METADATA
  | keyof typeof SYSTEM_ACTION_METADATA
  | keyof typeof CANVAS_ACTION_METADATA
  | keyof typeof EDITOR_ACTION_METADATA;

export interface ActionMetadata {
  id: ActionId;
  /** Short imperative title, e.g. "Create playlist". */
  title: string;
  /** One or two sentences an agent can read to decide whether to call it. */
  description: string;
  risk: ActionRiskClass;
  site: ActionExecutionSite;
  /** It returns a picture an agent can check its work with. Only for reads. */
  looks?: true;
}
