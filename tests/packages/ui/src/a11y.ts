// Dependency-free accessibility assertions for ui primitives (no axe). Checks
// the structural rules that regress most: interactive elements have an
// accessible name, ARIA roles that require values have them, and ids that ARIA
// attributes reference exist.

const INTERACTIVE = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="switch"], [role="checkbox"], [role="tab"], [role="menuitem"], [role="slider"]';

function textOf(id: string, root: Document): string {
  return (root.getElementById(id)?.textContent ?? '').trim();
}

export function accessibleName(el: Element): string {
  const doc = el.ownerDocument;
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) return labelledBy.split(/\s+/).map((id) => textOf(id, doc)).join(' ').trim();
  const label = el.getAttribute('aria-label')?.trim();
  if (label) return label;
  const id = el.getAttribute('id');
  if (id) {
    const forLabel = doc.querySelector(`label[for="${id}"]`);
    if (forLabel?.textContent?.trim()) return forLabel.textContent.trim();
  }
  const wrapping = el.closest('label');
  if (wrapping?.textContent?.trim()) return wrapping.textContent.trim();
  return (el.textContent ?? '').trim() || el.getAttribute('title')?.trim() || '';
}

/** Returns human-readable violations; empty means clean. */
export function a11yViolations(root: Element | Document): string[] {
  const scope = root instanceof Document ? root.documentElement : root;
  const doc = scope.ownerDocument;
  const out: string[] = [];
  for (const el of scope.querySelectorAll(INTERACTIVE)) {
    if (el.getAttribute('aria-hidden') === 'true') continue;
    if (!accessibleName(el)) out.push(`${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''} has no accessible name`);
  }
  for (const el of scope.querySelectorAll('[role="progressbar"], [role="meter"], [role="slider"]')) {
    if (el.getAttribute('aria-valuemax') === null && el.getAttribute('aria-valuenow') === null && el.getAttribute('role') !== 'progressbar') {
      out.push(`${el.getAttribute('role')} missing aria-value*`);
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) {
    for (const el of scope.querySelectorAll(`[${attr}]`)) {
      for (const id of el.getAttribute(attr)!.split(/\s+/)) {
        if (id && !doc.getElementById(id)) out.push(`${attr}="${id}" references a missing element`);
      }
    }
  }
  return out;
}
