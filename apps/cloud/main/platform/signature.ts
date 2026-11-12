// OS code-signature verification for downloaded installers. The SHA-512 in a
// release's latest*.yml proves the download matches what that same release
// published; it says nothing about who published it. The OS signature does.
//
// Policy (see docs/adr/0130): the trust anchor is LumaCloud's own signature.
//  - Cloud is validly signed  -> enforce: an artifact must be validly signed
//    by the same team (macOS) / publisher (Windows), else it is refused.
//  - Cloud is unsigned        -> never run an artifact whose signature is
//    present but INVALID; a valid foreign signature is reported as `signed`;
//    an unsigned artifact is reported `unverified` and may still install.
//  - Fail closed: if either side cannot be inspected (`unsupported`: the
//    signing tool is missing, timed out, or errored) the artifact is refused.
//    An unreadable self-signature must never degrade enforcement to
//    "unverified, installs anyway".
//  - Linux has no OS signing for AppImage/deb and does not use this module;
//    its artifacts are always reported `unverified` by the Linux adapter.
//
// Every process runs through the injected `ExecFn` (argv arrays, no shell),
// so this is unit-testable with a scripted exec.
import type { ArtifactVerification } from '../../shared/desktop-api';
import type { ExecFn } from './adapter';

export type SignatureState = 'valid' | 'unsigned' | 'invalid' | 'unsupported';

export interface SignatureInspection {
  state: SignatureState;
  /** macOS team identifier / Windows certificate common name. */
  signer: string | null;
  detail: string;
}

export class SignatureRefusedError extends Error {
  readonly code = 'signature';
  constructor(message: string) {
    super(message);
    this.name = 'SignatureRefusedError';
  }
}

const unsupported = (detail: string): SignatureInspection => ({ state: 'unsupported', signer: null, detail });

/** Quotes a value for a PowerShell single-quoted literal. */
export function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Inspects a macOS `.app`. `gatekeeper` adds the `spctl` assessment (used for
 * downloaded artifacts); Cloud's own identity is read without it so a locally
 * signed, un-notarized build still yields a team id.
 */
export async function inspectMacBundle(
  exec: ExecFn,
  bundlePath: string,
  options: { gatekeeper: boolean; signal?: AbortSignal },
): Promise<SignatureInspection> {
  try {
    const verify = await exec('codesign', ['--verify', '--deep', '--strict', bundlePath], {
      signal: options.signal,
      timeoutMs: 120_000,
    });
    if (verify.code !== 0) {
      if (/not signed at all/i.test(verify.stderr)) {
        return { state: 'unsigned', signer: null, detail: 'The app is not code signed.' };
      }
      return { state: 'invalid', signer: null, detail: `Code signature is invalid: ${verify.stderr.trim()}` };
    }

    const display = await exec('codesign', ['-dv', '--verbose=2', bundlePath], {
      signal: options.signal,
      timeoutMs: 60_000,
    });
    const team = /^TeamIdentifier=(.+)$/m.exec(`${display.stderr}\n${display.stdout}`)?.[1]?.trim();
    if (!team || /^not set$/i.test(team)) {
      // Ad-hoc / linker-signed: internally consistent but names no publisher.
      return { state: 'unsigned', signer: null, detail: 'The app is ad-hoc signed and names no publisher.' };
    }

    if (options.gatekeeper) {
      const assess = await exec('spctl', ['--assess', '--type', 'execute', bundlePath], {
        signal: options.signal,
        timeoutMs: 120_000,
      });
      if (assess.code !== 0) {
        return {
          state: 'invalid',
          signer: team,
          detail: `Gatekeeper rejected the app: ${assess.stderr.trim() || 'assessment failed'}`,
        };
      }
    }
    return { state: 'valid', signer: team, detail: `Signed by team ${team}.` };
  } catch (error) {
    if ((error as { name?: unknown })?.name === 'AbortError') throw error;
    return unsupported(`Could not run codesign: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function commonName(subject: string): string | null {
  const match = /(?:^|,\s*)CN=(?:"((?:[^"]|"")+)"|([^,]+))/.exec(subject);
  const value = match?.[1]?.replace(/""/g, '"') ?? match?.[2];
  return value?.trim() || null;
}

/** Inspects a Windows executable via Authenticode. */
export async function inspectWindowsFile(
  exec: ExecFn,
  filePath: string,
  options: { signal?: AbortSignal } = {},
): Promise<SignatureInspection> {
  const command =
    `$s = Get-AuthenticodeSignature -LiteralPath ${psQuote(filePath)}; ` +
    `Write-Output ('STATUS=' + $s.Status); ` +
    `if ($s.SignerCertificate) { Write-Output ('SUBJECT=' + $s.SignerCertificate.Subject) }`;
  try {
    const result = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], {
      signal: options.signal,
      timeoutMs: 60_000,
    });
    if (result.code !== 0) return unsupported(`Authenticode check failed: ${result.stderr.trim()}`);
    const status = /^STATUS=(.*)$/m.exec(result.stdout)?.[1]?.trim() ?? '';
    const subject = /^SUBJECT=(.*)$/m.exec(result.stdout)?.[1]?.trim() ?? '';
    const signer = commonName(subject);
    if (status === 'Valid') {
      return signer
        ? { state: 'valid', signer, detail: `Signed by ${signer}.` }
        : { state: 'invalid', signer: null, detail: 'Authenticode reports Valid but names no publisher.' };
    }
    if (status === 'NotSigned') return { state: 'unsigned', signer: null, detail: 'The installer is not signed.' };
    if (!status) return unsupported('Authenticode returned no status.');
    return { state: 'invalid', signer, detail: `Authenticode status: ${status}.` };
  } catch (error) {
    if ((error as { name?: unknown })?.name === 'AbortError') throw error;
    return unsupported(`Could not run PowerShell: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Platforms with no OS signing for their installer kinds (AppImage, deb). */
export function inspectUnsupported(reason: string): SignatureInspection {
  return unsupported(reason);
}

const sameSigner = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Applies the policy. Returns the verdict to show the user, or throws a
 * `SignatureRefusedError` when the artifact must not be executed.
 */
export function evaluateTrust(
  artifact: SignatureInspection,
  self: SignatureInspection,
): ArtifactVerification {
  if (artifact.state === 'invalid') {
    throw new SignatureRefusedError(`Refusing to install: ${artifact.detail}`);
  }
  if (artifact.state === 'unsupported') {
    throw new SignatureRefusedError(`Refusing to install: the download's signature could not be checked. ${artifact.detail}`);
  }
  if (self.state === 'unsupported') {
    throw new SignatureRefusedError(
      `Refusing to install: LumaCloud could not check its own signature, so it cannot judge the download. ${self.detail}`,
    );
  }

  if (self.state === 'valid') {
    if (artifact.state === 'valid' && sameSigner(artifact.signer, self.signer)) {
      return { trust: 'verified', signer: artifact.signer, message: `Verified publisher ${artifact.signer}.` };
    }
    if (artifact.state === 'valid') {
      throw new SignatureRefusedError(
        `Refusing to install: signed by ${artifact.signer}, but LumaCloud only installs releases signed by ${self.signer}.`,
      );
    }
    throw new SignatureRefusedError(
      `Refusing to install: the download is not signed, but LumaCloud only installs releases signed by ${self.signer}.`,
    );
  }

  if (self.state === 'invalid') {
    throw new SignatureRefusedError(`Refusing to install: LumaCloud's own signature is invalid. ${self.detail}`);
  }

  if (artifact.state === 'valid') {
    return { trust: 'signed', signer: artifact.signer, message: `Signed by ${artifact.signer}.` };
  }
  return { trust: 'unverified', signer: null, message: 'Unverified publisher. The download is not code signed.' };
}

export interface SignatureTrust {
  /** Inspects `target`, applies the policy, and returns the verdict or throws. */
  verify: (target: string, signal?: AbortSignal) => Promise<ArtifactVerification>;
}

/**
 * Binds an inspector to Cloud's own identity. Cloud's inspection is made once
 * and remembered (a signature does not change while the process runs);
 * `selfTarget` undefined means an unpackaged/dev build, which is unsigned.
 */
export function createSignatureTrust(options: {
  inspect: (target: string, signal?: AbortSignal) => Promise<SignatureInspection>;
  inspectSelf?: (target: string) => Promise<SignatureInspection>;
  selfTarget?: string;
}): SignatureTrust {
  let selfPromise: Promise<SignatureInspection> | null = null;
  const self = (): Promise<SignatureInspection> => {
    if (!options.selfTarget) {
      return Promise.resolve({ state: 'unsigned', signer: null, detail: 'LumaCloud is not a packaged build.' });
    }
    if (!selfPromise) {
      const pending = Promise.resolve()
        .then(() => (options.inspectSelf ?? options.inspect)(options.selfTarget as string))
        .catch((error: unknown) =>
          unsupported(`Could not inspect LumaCloud: ${error instanceof Error ? error.message : String(error)}`),
        );
      selfPromise = pending;
      // A failed inspection is not remembered: the next install tries again
      // (it still refuses meanwhile).
      void pending.then((result) => {
        if (result.state === 'unsupported' && selfPromise === pending) selfPromise = null;
      });
    }
    return selfPromise;
  };
  return {
    verify: async (target, signal) => evaluateTrust(await options.inspect(target, signal), await self()),
  };
}
