// Provider marks for Settings › Assistant. Bundled the same way as the model
// vendor marks (see `model-vendor-logo.tsx`): static, trusted SVG from the app
// bundle, so inlining it carries no injection risk.
import type { AgentProviderId } from '@lumacast/agent-model';
import { cn } from '@lumacast/ui';
import { Plug } from '@phosphor-icons/react';

import anthropicSvg from '@lobehub/icons-static-svg/icons/claude.svg?raw';
import openaiSvg from '@lobehub/icons-static-svg/icons/openai.svg?raw';
import googleSvg from '@lobehub/icons-static-svg/icons/gemini.svg?raw';
import opencodeSvg from '@lobehub/icons-static-svg/icons/opencode.svg?raw';
import groqSvg from '@lobehub/icons-static-svg/icons/groq.svg?raw';
import openrouterSvg from '@lobehub/icons-static-svg/icons/openrouter.svg?raw';

const PROVIDER_LOGOS: Readonly<Record<Exclude<AgentProviderId, 'openai-compatible'>, string>> = {
  anthropic: anthropicSvg,
  openai: openaiSvg,
  google: googleSvg,
  opencode: opencodeSvg,
  groq: groqSvg,
  openrouter: openrouterSvg,
};

/** A provider's mark, or a plug for a server that has none. */
export function ProviderLogo({ provider, className }: { provider: AgentProviderId; className?: string }) {
  const box = cn('inline-flex size-icon-lg shrink-0 items-center justify-center', className);
  if (provider === 'openai-compatible') {
    return <span aria-hidden="true" className={box}><Plug className="size-icon-md" /></span>;
  }
  return <span aria-hidden="true" className={cn(box, '[&>svg]:size-full')} dangerouslySetInnerHTML={{ __html: PROVIDER_LOGOS[provider] }} />;
}
