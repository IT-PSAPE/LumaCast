// Standalone Fetch handler. Deploy separately from Electron, never in an app bundle.
interface Bindings {
  LUMASTREAM_GOOGLE_CLIENT_ID: string;
  LUMASTREAM_GOOGLE_CLIENT_SECRET: string;
}

const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

function failure(error: string, status = 400) {
  return Response.json({ error }, { status, headers });
}

// Accept only the two exact forms sent by the desktop PKCE flow. In particular,
// callers cannot change the upstream, client credentials, scopes or redirect host.
function validGrant(form: URLSearchParams): boolean {
  const grant = form.get('grant_type');
  const fields = grant === 'authorization_code'
    ? ['client_id', 'grant_type', 'code', 'code_verifier', 'redirect_uri']
    : ['client_id', 'grant_type', 'refresh_token'];
  if (form.size !== fields.length || !fields.every((name) => form.get(name))) return false;
  if (grant !== 'authorization_code') return grant === 'refresh_token';
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/oauth2callback$/.exec(form.get('redirect_uri')!)?.[1];
  return Boolean(port && Number(port) <= 65535 && /^[\w.~-]{43,128}$/.test(form.get('code_verifier')!));
}

export async function handleTokenRequest(request: Request, env: Bindings, send: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || url.pathname !== '/youtube/token' || url.search) return failure('invalid_request', 404);
  if (request.method !== 'POST') return failure('invalid_request', 405);
  if (request.headers.has('origin') || request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    return failure('invalid_request', 415);
  }
  const id = env.LUMASTREAM_GOOGLE_CLIENT_ID?.trim();
  const secret = env.LUMASTREAM_GOOGLE_CLIENT_SECRET?.trim();
  if (!id || !secret) return failure('invalid_client', 503);
  try {
    const reader = request.body?.getReader();
    if (!reader) return failure('invalid_request');
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 16 * 1024) {
        await reader.cancel();
        return failure('invalid_request', 413);
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    const form = new URLSearchParams(body + decoder.decode());
    if (form.get('client_id') !== id) return failure('invalid_client');
    if (!validGrant(form)) return failure('invalid_request');
    form.set('client_secret', secret);
    const upstream = await send('https://oauth2.googleapis.com/token', {
      method: 'POST', body: form, redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
    });
    const data = await upstream.json() as Record<string, unknown>;
    if (!upstream.ok) {
      const allowed = ['invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'redirect_uri_mismatch', 'access_denied'];
      return failure(typeof data.error === 'string' && allowed.includes(data.error) ? data.error : 'server_error', upstream.status);
    }
    if (typeof data.access_token !== 'string' || !data.access_token) return failure('server_error', 502);
    return Response.json({
      access_token: data.access_token,
      refresh_token: typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : undefined,
      expires_in: typeof data.expires_in === 'number' ? data.expires_in : undefined,
    }, { headers });
  } catch {
    return failure('server_error', 502);
  }
}

export default {
  fetch(request: Request) {
    return handleTokenRequest(request, {
      LUMASTREAM_GOOGLE_CLIENT_ID: process.env.LUMASTREAM_GOOGLE_CLIENT_ID ?? '',
      LUMASTREAM_GOOGLE_CLIENT_SECRET: process.env.LUMASTREAM_GOOGLE_CLIENT_SECRET ?? '',
    });
  },
};
