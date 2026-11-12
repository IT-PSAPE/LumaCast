export function instructions(): string;
export function generateManifestKey(
  outputPath: string,
  options?: { generate?: (type: 'ed25519') => { privateKey: { export: (options: { type: 'pkcs8'; format: 'pem' }) => string | Buffer } }; ignored?: (target: string) => boolean },
): { target: string; keyId: string; publicKey: string; trustKeyEntry: string; secretCommand: string };
