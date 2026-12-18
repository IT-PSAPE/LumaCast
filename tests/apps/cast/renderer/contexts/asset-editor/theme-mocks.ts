// Shared mutable registry that the theme tests' module mocks read from on every
// call. It lives in its own import-free module so a `vi.mock` factory can load
// it without re-entering the module graph under test.
export const themeMocks = {
  cast: {
    snapshot: null as unknown,
    mutatePatch: null as unknown,
    runOperation: null as unknown,
    setStatusText: null as unknown,
  },
  project: { value: null as unknown },
  workbench: { state: null as unknown },
};
