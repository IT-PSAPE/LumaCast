import { AlignBottom, AlignCenterHorizontal, AlignCenterVertical, AlignLeft, AlignRight, AlignTop } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import type { SlideElement } from '@lumacast/composition';
import { Label, Button, Toolbar } from '@lumacast/ui';
import { useElements } from '../../contexts/canvas/canvas-context';
import { FieldInput } from '../../components/form/field';
import { parseNumber } from '../../utils/slides';
import { Section } from '../../components/layout/inspector-section';

function selectionOrigin(elements: SlideElement[]) {
  if (elements.length === 0) return null;
  return {
    x: Math.min(...elements.map((element) => element.x)),
    y: Math.min(...elements.map((element) => element.y)),
  };
}

function sharedOpacity(elements: SlideElement[]): number | null {
  if (elements.length === 0) return null;
  const opacity = elements[0].opacity;
  return elements.every((element) => Math.abs(element.opacity - opacity) < 0.0001) ? opacity : null;
}

export function MultiSelectionInspector() {
  const {
    selectedElementIds,
    effectiveElements,
    nudgeSelection,
    commitElementUpdates,
    alignSelection,
    distributeSelection,
    groupSelection,
    ungroupSelection,
    duplicateSelection,
    deleteSelected,
  } = useElements();

  const selectedElements = useMemo(
    () => effectiveElements.filter((element) => selectedElementIds.includes(element.id)),
    [effectiveElements, selectedElementIds],
  );
  const editableElements = useMemo(
    () => selectedElements.filter((element) => !element.payload.locked),
    [selectedElements],
  );
  const origin = useMemo(() => selectionOrigin(editableElements), [editableElements]);
  const opacity = useMemo(() => sharedOpacity(editableElements), [editableElements]);
  const selectedGroups = selectedElements.filter((element) => element.type === 'group' && !element.payload.locked);
  const lockedCount = selectedElements.length - editableElements.length;
  const selectionKey = selectedElementIds.join('\u0000');
  const [xDraft, setXDraft] = useState('');
  const [yDraft, setYDraft] = useState('');
  const [opacityDraft, setOpacityDraft] = useState('');

  const originX = origin?.x;
  const originY = origin?.y;
  useEffect(() => {
    setXDraft(originX !== undefined ? String(Math.round(originX)) : '');
    setYDraft(originY !== undefined ? String(Math.round(originY)) : '');
  }, [originX, originY, selectionKey]);

  useEffect(() => {
    setOpacityDraft(opacity === null ? '' : String(Math.round(opacity * 100)));
  }, [opacity, selectionKey]);

  function commitPosition(axis: 'x' | 'y') {
    if (!origin) return;
    const draft = axis === 'x' ? xDraft : yDraft;
    const current = origin[axis];
    const displayedCurrent = Math.round(current);
    const requested = parseNumber(draft, displayedCurrent);
    if (requested === displayedCurrent) return;
    const delta = requested - current;
    if (axis === 'x') void nudgeSelection(delta, 0).catch(() => undefined);
    else void nudgeSelection(0, delta).catch(() => undefined);
  }

  function commitOpacity() {
    if (editableElements.length === 0 || opacityDraft.trim() === '') return;
    const requestedPercent = parseNumber(opacityDraft, opacity === null ? 100 : Math.round(opacity * 100));
    const nextOpacity = Math.max(0, Math.min(1, requestedPercent / 100));
    const updates = editableElements
      .filter((element) => Math.abs(element.opacity - nextOpacity) >= 0.0001)
      .map((element) => ({ id: element.id, opacity: nextOpacity }));
    if (updates.length > 0) void commitElementUpdates(updates, true).catch(() => undefined);
  }

  const canAlign = editableElements.length >= 2;
  const canDistribute = editableElements.length >= 3;

  return (
    <>
      <Section.Root>
        <Section.Header>
          <Label.sm>{`${selectedElementIds.length} selected`}</Label.sm>
          {lockedCount > 0 ? <span className="ml-auto text-body-sm text-tertiary">{lockedCount} locked</span> : null}
        </Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <FieldInput
              type="number"
              label="Selection X"
              value={xDraft}
              disabled={!origin}
              onChange={setXDraft}
              onBlur={() => commitPosition('x')}
            />
            <FieldInput
              type="number"
              label="Selection Y"
              value={yDraft}
              disabled={!origin}
              onChange={setYDraft}
              onBlur={() => commitPosition('y')}
            />
          </Section.Row>
          <Section.Row columns={2}>
            <FieldInput
              type="number"
              label="Opacity (%)"
              value={opacityDraft}
              placeholder={opacity === null && editableElements.length > 0 ? 'Mixed' : undefined}
              min={0}
              max={100}
              step={1}
              disabled={editableElements.length === 0}
              onChange={setOpacityDraft}
              onBlur={commitOpacity}
            />
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header><Label.sm>Align</Label.sm></Section.Header>
        <Section.Body>
          <Section.Row columns={2}>
            <Toolbar variant="segmented" label="Align horizontally">
              <Toolbar.Button icon variant="ghost" disabled={!canAlign} onClick={() => { void alignSelection('left', 'selection').catch(() => undefined); }} title="Align left" aria-label="Align left">
                <AlignLeft className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" disabled={!canAlign} onClick={() => { void alignSelection('centerX', 'selection').catch(() => undefined); }} title="Align center" aria-label="Align center">
                <AlignCenterHorizontal className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" disabled={!canAlign} onClick={() => { void alignSelection('right', 'selection').catch(() => undefined); }} title="Align right" aria-label="Align right">
                <AlignRight className="size-icon-md" />
              </Toolbar.Button>
            </Toolbar>
            <Toolbar variant="segmented" label="Align vertically">
              <Toolbar.Button icon variant="ghost" disabled={!canAlign} onClick={() => { void alignSelection('top', 'selection').catch(() => undefined); }} title="Align top" aria-label="Align top">
                <AlignTop className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" disabled={!canAlign} onClick={() => { void alignSelection('centerY', 'selection').catch(() => undefined); }} title="Align middle" aria-label="Align middle">
                <AlignCenterVertical className="size-icon-md" />
              </Toolbar.Button>
              <Toolbar.Button icon variant="ghost" disabled={!canAlign} onClick={() => { void alignSelection('bottom', 'selection').catch(() => undefined); }} title="Align bottom" aria-label="Align bottom">
                <AlignBottom className="size-icon-md" />
              </Toolbar.Button>
            </Toolbar>
          </Section.Row>
          <Section.Row columns={2}>
            <Button variant="ghost" className="flex-1" disabled={!canDistribute} onClick={() => { void distributeSelection('horizontal').catch(() => undefined); }}>
              Distribute horizontally
            </Button>
            <Button variant="ghost" className="flex-1" disabled={!canDistribute} onClick={() => { void distributeSelection('vertical').catch(() => undefined); }}>
              Distribute vertically
            </Button>
          </Section.Row>
        </Section.Body>
      </Section.Root>

      <Section.Root>
        <Section.Header><Label.sm>Objects</Label.sm></Section.Header>
        <Section.Body>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="ghost" disabled={editableElements.length < 2} onClick={() => { void groupSelection().catch(() => undefined); }}>
              Group
            </Button>
            {selectedGroups.length === 1 ? (
              <Button variant="ghost" onClick={() => { void ungroupSelection(selectedGroups[0].id).catch(() => undefined); }}>
                Ungroup
              </Button>
            ) : null}
            <Button variant="ghost" disabled={selectedElements.length === 0} onClick={() => { void duplicateSelection().catch(() => undefined); }}>
              Duplicate
            </Button>
            <Button variant="danger" disabled={selectedElements.length === 0} onClick={() => { void deleteSelected().catch(() => undefined); }}>
              Delete
            </Button>
          </div>
        </Section.Body>
      </Section.Root>
    </>
  );
}
