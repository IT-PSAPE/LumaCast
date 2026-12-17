const WASM_DATA_URL_PREFIX = 'data:application/wasm;base64,';

function decodeWasmDataUrl(url: string): ArrayBuffer {
  if (!url.startsWith(WASM_DATA_URL_PREFIX)) throw new Error('Expected an embedded WebAssembly binary.');
  const binary = atob(url.slice(WASM_DATA_URL_PREFIX.length));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/** Load the embedded binary without a CSP-governed fetch and check compilation before starting the worklet. */
export async function loadRnnoiseWasm({ url, simdUrl }: { url: string; simdUrl: string }): Promise<ArrayBuffer> {
  const simdBinary = decodeWasmDataUrl(simdUrl);
  const binary = WebAssembly.validate(simdBinary) ? simdBinary : decodeWasmDataUrl(url);
  // The RNNoise processor initializes asynchronously and does not report its
  // compilation failure to the node. Surface CSP or binary failures here.
  await WebAssembly.compile(binary);
  return binary;
}
