import { describe, expect, it, vi } from 'vitest';
import {
  createSignatureTrust,
  evaluateTrust,
  inspectMacBundle,
  psQuote,
  SignatureRefusedError,
  type SignatureInspection,
  type SignatureState,
} from '../../../../../apps/cloud/main/platform/signature';

const inspection = (state: SignatureState, signer: string | null = null): SignatureInspection => ({
  state,
  signer,
  detail: `${state} detail`,
});

type Outcome = { trust: 'verified' | 'signed' | 'unverified' } | 'refused';

/**
 * Every self x artifact combination. "same" / "other" are signer relations
 * between two valid signatures.
 */
const MATRIX: Array<{ self: SignatureInspection; artifact: SignatureInspection; expected: Outcome; name: string }> = [
  // Cloud validly signed: enforce.
  { name: 'self valid / artifact valid same signer', self: inspection('valid', 'TEAM1'), artifact: inspection('valid', 'TEAM1'), expected: { trust: 'verified' } },
  { name: 'self valid / artifact valid same signer (case-insensitive)', self: inspection('valid', 'Acme Inc'), artifact: inspection('valid', 'acme inc'), expected: { trust: 'verified' } },
  { name: 'self valid / artifact valid other signer', self: inspection('valid', 'TEAM1'), artifact: inspection('valid', 'TEAM2'), expected: 'refused' },
  { name: 'self valid / artifact unsigned', self: inspection('valid', 'TEAM1'), artifact: inspection('unsigned'), expected: 'refused' },
  { name: 'self valid / artifact invalid', self: inspection('valid', 'TEAM1'), artifact: inspection('invalid', 'TEAM1'), expected: 'refused' },
  { name: 'self valid / artifact unsupported', self: inspection('valid', 'TEAM1'), artifact: inspection('unsupported'), expected: 'refused' },
  // Cloud's own signature is broken.
  { name: 'self invalid / artifact valid', self: inspection('invalid', 'TEAM1'), artifact: inspection('valid', 'TEAM1'), expected: 'refused' },
  { name: 'self invalid / artifact unsigned', self: inspection('invalid'), artifact: inspection('unsigned'), expected: 'refused' },
  { name: 'self invalid / artifact invalid', self: inspection('invalid'), artifact: inspection('invalid'), expected: 'refused' },
  { name: 'self invalid / artifact unsupported', self: inspection('invalid'), artifact: inspection('unsupported'), expected: 'refused' },
  // Cloud unsigned (dev/local build): permissive except for broken signatures.
  { name: 'self unsigned / artifact valid', self: inspection('unsigned'), artifact: inspection('valid', 'TEAM2'), expected: { trust: 'signed' } },
  { name: 'self unsigned / artifact unsigned', self: inspection('unsigned'), artifact: inspection('unsigned'), expected: { trust: 'unverified' } },
  { name: 'self unsigned / artifact invalid', self: inspection('unsigned'), artifact: inspection('invalid', 'TEAM2'), expected: 'refused' },
  { name: 'self unsigned / artifact unsupported', self: inspection('unsigned'), artifact: inspection('unsupported'), expected: 'refused' },
  // Cloud cannot inspect itself: fail CLOSED, never degrade to "unverified".
  { name: 'self unsupported / artifact valid', self: inspection('unsupported'), artifact: inspection('valid', 'TEAM1'), expected: 'refused' },
  { name: 'self unsupported / artifact unsigned', self: inspection('unsupported'), artifact: inspection('unsigned'), expected: 'refused' },
  { name: 'self unsupported / artifact invalid', self: inspection('unsupported'), artifact: inspection('invalid'), expected: 'refused' },
  { name: 'self unsupported / artifact unsupported', self: inspection('unsupported'), artifact: inspection('unsupported'), expected: 'refused' },
];

describe('evaluateTrust: self state x artifact state', () => {
  it.each(MATRIX)('$name', ({ self, artifact, expected }) => {
    if (expected === 'refused') {
      expect(() => evaluateTrust(artifact, self)).toThrow(SignatureRefusedError);
    } else {
      expect(evaluateTrust(artifact, self).trust).toBe(expected.trust);
    }
  });

  it('covers every combination of the four states', () => {
    const states = ['valid', 'unsigned', 'invalid', 'unsupported'];
    const covered = new Set(MATRIX.map((row) => `${row.self.state}/${row.artifact.state}`));
    for (const self of states) for (const artifact of states) expect(covered).toContain(`${self}/${artifact}`);
  });

  it('refusal messages name the cause', () => {
    expect(() => evaluateTrust(inspection('valid', 'B'), inspection('valid', 'A'))).toThrow(/signed by B.*only installs releases signed by A/);
    expect(() => evaluateTrust(inspection('unsigned'), inspection('valid', 'A'))).toThrow(/not signed/);
    expect(() => evaluateTrust(inspection('unsigned'), inspection('unsupported'))).toThrow(/could not check its own signature/);
    expect(() => evaluateTrust(inspection('unsupported'), inspection('unsigned'))).toThrow(/could not be checked/);
  });
});

describe('createSignatureTrust', () => {
  it('treats an unpackaged build (no selfTarget) as unsigned, not unsupported', async () => {
    const trust = createSignatureTrust({ inspect: async () => inspection('unsigned') });
    await expect(trust.verify('/x')).resolves.toMatchObject({ trust: 'unverified' });
  });

  it('a packaged Cloud whose self-inspection is unsupported refuses even a validly signed artifact', async () => {
    const trust = createSignatureTrust({
      inspect: async () => inspection('valid', 'TEAM1'),
      inspectSelf: async () => inspection('unsupported'),
      selfTarget: '/Applications/LumaCloud.app',
    });
    await expect(trust.verify('/staged.app')).rejects.toBeInstanceOf(SignatureRefusedError);
  });

  it('a packaged Cloud whose self-inspection throws also fails closed', async () => {
    const trust = createSignatureTrust({
      inspect: async () => inspection('unsigned'),
      inspectSelf: async () => {
        throw new Error('spawn codesign ENOENT');
      },
      selfTarget: '/Applications/LumaCloud.app',
    });
    await expect(trust.verify('/staged.app')).rejects.toThrow(/could not check its own signature.*ENOENT/);
  });

  it('does not remember a failed self-inspection: the next install retries', async () => {
    const inspectSelf = vi
      .fn<(target: string) => Promise<SignatureInspection>>()
      .mockResolvedValueOnce(inspection('unsupported'))
      .mockResolvedValue(inspection('valid', 'TEAM1'));
    const trust = createSignatureTrust({
      inspect: async () => inspection('valid', 'TEAM1'),
      inspectSelf,
      selfTarget: '/Applications/LumaCloud.app',
    });
    await expect(trust.verify('/a')).rejects.toBeInstanceOf(SignatureRefusedError);
    await expect(trust.verify('/b')).resolves.toMatchObject({ trust: 'verified' });
    expect(inspectSelf).toHaveBeenCalledTimes(2);
  });

  it('remembers a successful self-inspection (a signature does not change while running)', async () => {
    const inspectSelf = vi.fn(async () => inspection('valid', 'TEAM1'));
    const trust = createSignatureTrust({
      inspect: async () => inspection('valid', 'TEAM1'),
      inspectSelf,
      selfTarget: '/Applications/LumaCloud.app',
    });
    await trust.verify('/a');
    await trust.verify('/b');
    expect(inspectSelf).toHaveBeenCalledTimes(1);
  });
});

describe('inspectMacBundle reports unsupported when codesign cannot run', () => {
  it('maps a spawn failure to unsupported (which evaluateTrust then refuses)', async () => {
    const exec = vi.fn(async () => {
      throw new Error('spawn codesign ENOENT');
    });
    const result = await inspectMacBundle(exec, '/x.app', { gatekeeper: false });
    expect(result.state).toBe('unsupported');
    expect(() => evaluateTrust(result, inspection('valid', 'T'))).toThrow(SignatureRefusedError);
  });
});

describe('psQuote', () => {
  it('doubles single quotes and wraps in single quotes', () => {
    expect(psQuote("a'b")).toBe("'a''b'");
    expect(psQuote('$(calc) `x` "y"')).toBe('\'$(calc) `x` "y"\'');
  });
});
