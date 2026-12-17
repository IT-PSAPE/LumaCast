export type PackPlanStep =
  | { kind: 'script'; file: string; label: string }
  | { kind: 'bin'; packageName: string; commandName: string; args: string[]; label: string }
  | { kind: 'builder'; args: string[]; label: string };

export function createPackPlan(withoutZoom: boolean): PackPlanStep[];
export function parseOptions(args: string[]): { withoutZoom: boolean };
export function validateNoZoomHost(platform: string, arch: string): void;
