import { youtubeClientErrorMessage } from '@lumacast/stream-model';
import type { ServerResponse } from 'node:http';

export interface SignInBrand {
  appName?: string;
  icon?: string;
}

export type SignInProvider = 'YouTube' | 'Zoom';
const logos = {
  YouTube: '<svg width="40" height="40" viewBox="0 0 256 256" fill="#ff0033"><path d="M234.33,69.52a24,24,0,0,0-14.49-16.4C185.56,39.88,131,40,128,40s-57.56-.12-91.84,13.12a24,24,0,0,0-14.49,16.4C19.08,79.5,16,97.74,16,128s3.08,48.5,5.67,58.48a24,24,0,0,0,14.49,16.41C69,215.56,120.4,216,127.34,216h1.32c6.94,0,58.37-.44,91.18-13.11a24,24,0,0,0,14.49-16.41c2.59-10,5.67-28.22,5.67-58.48S236.92,79.5,234.33,69.52Zm-73.74,65-40,28A8,8,0,0,1,108,156V100a8,8,0,0,1,12.59-6.55l40,28a8,8,0,0,1,0,13.1Z"/></svg>',
  Zoom: '<svg width="56" height="56" viewBox="0 0 56 56" fill="#2d8cff"><rect width="56" height="56" rx="13"/><path fill="white" d="M9 18h20a5 5 0 0 1 5 5v15H14a5 5 0 0 1-5-5zm28 7 9-6.6a.65.65 0 0 1 1 .55v18.1a.65.65 0 0 1-1 .55L37 31z"/></svg>',
};

type Outcome = 'connected' | 'failed' | 'cancelled';

/** This page runs on the loopback callback. Only render fixed copy and app artwork, never callback or account data. */
export function writeSignInResult(response: ServerResponse, provider: SignInProvider, outcome: Outcome, brand: SignInBrand, error?: unknown): void {
  if (response.destroyed || response.writableEnded) return;
  const app = brand.appName === 'LumaCast' ? 'LumaCast' : 'LumaStream';
  const logo = logos[provider];
  const clientError = provider === 'YouTube' && error instanceof Error ? youtubeClientErrorMessage(error.message) : undefined;
  const icon = brand.icon ? `<img alt="" width="56" height="56" src="data:image/svg+xml;base64,${Buffer.from(brand.icon).toString('base64')}">` : '';
  const { title, detail, color, glyph } = {
    connected: {
      title: `${provider} connected`,
      detail: provider === 'Zoom'
        ? `You can close this tab and choose a meeting in ${app}.`
        : `You can close this tab and choose a scheduled stream in ${app}.`,
      color: '#43d981', glyph: '<path d="m7.5 12 3 3 6-6"/>',
    },
    failed: {
      title: `Couldn’t connect ${provider}`,
      detail: clientError ?? `Return to ${app} to see what went wrong and how to reconnect.`,
      color: '#fd5f6a', glyph: '<path d="M12 7.5v5M12 16h.01"/>',
    },
    cancelled: {
      title: 'Sign-in cancelled',
      detail: `You can close this tab. To connect ${provider}, start again in ${app}.`,
      color: '#ff9960', glyph: '<path d="M8 12h8"/>',
    },
  }[outcome];

  response.writeHead(outcome === 'failed' ? 400 : 200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'x-content-type-options': 'nosniff',
    connection: 'close',
  });
  response.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${app}</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:16px;min-height:100vh;display:grid;place-items:center;background:#171717;color:#f6f6f6;
  font:14px/20px -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;text-align:center}
main{width:min(100%,448px);border:1px solid #2d2d2d;border-radius:12px;overflow:hidden;background:#1a1a1a;box-shadow:0 12px 40px #0003}
section{padding:48px 32px 32px}
.marks{display:flex;align-items:center;justify-content:center;gap:12px;color:${color};margin-bottom:24px}
.provider{display:grid;place-items:center;background:#fff;border-radius:13px;width:56px;height:56px;flex:none}
.line{width:32px;border-top:2px dotted #666}
.status{flex:none;width:32px;height:32px;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;fill:none}
h1{font-size:24px;font-weight:500;line-height:40px;margin:0}
p{color:#cbcbcb;margin:8px auto 0;max-width:320px;text-wrap:balance}
footer{border-top:1px solid #2d2d2d;padding:16px;color:#999;font-size:12px;line-height:16px}
span{padding:0 8px}
@media(max-width:380px){section{padding:32px 16px}.marks{gap:8px}h1{font-size:20px;line-height:28px}}
</style></head><body>
<main><section>
<div class="marks" aria-hidden="true">
${icon ? icon + '<i class="line"></i>' : ''}
<svg class="status" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5"/>${glyph}</svg>
<i class="line"></i>
<div class="provider">${logo}</div>
</div>
<h1>${title}</h1><p>${detail}</p>
</section><footer>Settings<span>›</span>Channels<span>›</span>${provider}</footer></main>
</body></html>`);
}
