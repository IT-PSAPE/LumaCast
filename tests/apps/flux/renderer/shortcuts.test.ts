// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { keepsKey } from '../../../../apps/flux/renderer/shortcuts';

afterEach(() => { document.body.innerHTML = ''; });
const show = (html: string) => { document.body.innerHTML = html; return (selector: string) => document.querySelector(selector); };

describe('who a key is for', () => {
  it('goes to the photos while the chat is open next to them', () => {
    const at = show('<button data-photo></button><div role="dialog" data-agent-chat><button id="history"></button><textarea></textarea></div>');
    expect(keepsKey(at('[data-photo]'), 'x')).toBe(false);
    expect(keepsKey(document.body, 'Escape')).toBe(false);
  });
  it('stays in the chat when that has the focus', () => {
    const at = show('<div role="dialog" data-agent-chat><button id="history"></button><textarea></textarea></div>');
    expect(keepsKey(at('#history'), 'x')).toBe(true);
    expect(keepsKey(at('textarea'), 'x')).toBe(true);
  });
  it('stays with a dialog, also when the chat is open', () => {
    show('<div role="dialog" data-agent-chat></div><div role="dialog"></div>');
    expect(keepsKey(document.body, 'x')).toBe(true);
  });
});
