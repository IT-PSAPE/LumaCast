import { AlignBottom, AlignCenterHorizontal, AlignCenterVertical, AlignLeft, AlignRight, AlignTop, Selection, Trash } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import type { SlideElement } from '@lumacast/composition';
import { Button, InspectorField, InspectorHeading, InspectorSection, Toolbar } from '@lumacast/ui';
import { useElements } from '../../contexts/canvas/canvas-context';
import { FieldInput } from '../../components/form/field';
import { parseNumber } from '../../utils/slides';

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
  const noneSelected = selectedElements.length === 0;

  return (
    <>
      <InspectorHeading icon={<Selection />} name={`${selectedElementIds.length} selected`} type={lockedCount > 0 ? `${lockedCount} locked` : undefined}>
        <Button.Icon variant="ghost" size="md" label="Delete" title="Delete" disabled={noneSelected} onClick={() => { void deleteSelected().catch(() => undefined); }}>
          <Trash />
        </Button.Icon>
      </InspectorHeading>

      <InspectorSection id="transform">
        <InspectorSection.Header>Transform</InspectorSection.Header>
        <InspectorSection.Body>
          <InspectorSection.Row columns={2}>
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
          </InspectorSection.Row>
          <InspectorSection.Row columns={2}>
            <FieldInput type="number" prefix="X" ariaLabel="Selection X" value={xDraft} disabled={!origin} onChange={setXDraft} onBlur={() => commitPosition('x')} />
            <FieldInput type="number" prefix="Y" ariaLabel="Selection Y" value={yDraft} disabled={!origin} onChange={setYDraft} onBlur={() => commitPosition('y')} />
          </InspectorSection.Row>
          <InspectorField label="Distribute">
            <div role="group" aria-label="Distribute" className="grid grid-cols-2 gap-2">
              <Button disabled={!canDistribute} onClick={() => { void distributeSelection('horizontal').catch(() => undefined); }}>
                Horizontally
              </Button>
              <Button disabled={!canDistribute} onClick={() => { void distributeSelection('vertical').catch(() => undefined); }}>
                Vertically
              </Button>
            </div>
          </InspectorField>
        </InspectorSection.Body>
      </InspectorSection>

      <InspectorSection id="appearance">
        <InspectorSection.Header>Appearance</InspectorSection.Header>
        <InspectorSection.Body>
          <InspectorSection.Row columns={2}>
            <FieldInput
              type="number"
              prefix="Opacity"
              suffix="%"
              ariaLabel="Opacity"
              value={opacityDraft}
              placeholder={opacity === null && editableElements.length > 0 ? 'Mixed' : undefined}
              min={0}
              max={100}
              step={1}
              disabled={editableElements.length === 0}
              onChange={setOpacityDraft}
              onBlur={commitOpacity}
            />
          </InspectorSection.Row>
        </InspectorSection.Body>
      </InspectorSection>

      <InspectorSection id="objects">
        <InspectorSection.Header>Objects</InspectorSection.Header>
        <InspectorSection.Body>
          <InspectorSection.Row columns={2}>
            <Button fullWidth disabled={editableElements.length < 2} onClick={() => { void groupSelection().catch(() => undefined); }}>
              Group
            </Button>
            <Button fullWidth disabled={noneSelected} onClick={() => { void duplicateSelection().catch(() => undefined); }}>
              Duplicate
            </Button>
            {selectedGroups.length === 1 ? (
              <Button fullWidth onClick={() => { void ungroupSelection(selectedGroups[0].id).catch(() => undefined); }}>
                Ungroup
              </Button>
            ) : null}
          </InspectorSection.Row>
        </InspectorSection.Body>
      </InspectorSection>
    </>
  );
}
