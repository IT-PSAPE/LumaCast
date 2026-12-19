export function check(options?: { rootDir?: string }): {
  ok: boolean;
  errors: string[];
  violations: Array<{ rule: string; from: string; to: string | null }>;
};
