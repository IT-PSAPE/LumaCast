import type { Dispatch, SetStateAction } from 'react';
import {
  Copy, FileAudio, FileVideo, Globe, Headphones, Image as ImageIcon, Images, Layers2, Mic, Monitor, MoreHorizontal, Move, Grid2X2,
  PanelsTopLeft, Plus, Presentation, Type, Webcam, X,
} from 'lucide-react';
import { Button, ContextMenu, DropdownMenu } from '@lumacast/ui';
import type { StreamSource } from '../../shared/desktop-api';
import { supportsSourceTransform } from '../source/source-ui';
import type { AddSourceMenuActions, SourceActions } from './sources-dock-model';

type TriggerRef = { current: HTMLButtonElement | null };

/** The Sources header's "more actions" menu: operates on the current selection. */
export function SourceActionsMenu({ open, onOpenChange, triggerRef, selectedSource, actions, onHide, onProperties, onFilters }: {
  open: boolean;
  onOpenChange: Dispatch<SetStateAction<boolean>>;
  triggerRef: TriggerRef;
  selectedSource: StreamSource | null;
  actions: SourceActions;
  onHide: () => void;
  onProperties: (sourceId: string) => void;
  onFilters: (sourceId: string) => void;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} className="source-menu" side="top" align="end" sideOffset={6} label="Source actions"
      trigger={<Button.Icon ref={triggerRef} variant="ghost" size="sm" label="More source actions"><MoreHorizontal size={16} /></Button.Icon>}>
      <ContextMenu.Item disabled={!selectedSource} onSelect={() => { if (selectedSource) onProperties(selectedSource.id); }}>Properties</ContextMenu.Item>
      <ContextMenu.Item disabled={!selectedSource} onSelect={() => { if (selectedSource) onFilters(selectedSource.id); }}>Filters</ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item disabled={!selectedSource} onSelect={() => actions.onCopySource()}><Copy size={14} />Copy Source</ContextMenu.Item>
      <ContextMenu.Item disabled={!actions.sourceClipboardAvailable || actions.working} onSelect={actions.onPasteSource}><Plus size={14} />Paste Source</ContextMenu.Item>
      <ContextMenu.Separator />
      {selectedSource?.kind === 'group'
        ? <ContextMenu.Item onSelect={() => actions.onUngroupSource()}><Layers2 size={14} />Ungroup</ContextMenu.Item>
        : <ContextMenu.Item disabled={!actions.canGroupSelectedSources} onSelect={actions.onGroupSources}><Layers2 size={14} />Group Sources</ContextMenu.Item>}
      <ContextMenu.Separator />
      <ContextMenu.Item disabled={!selectedSource || selectedSource.locked || !supportsSourceTransform(selectedSource)} onSelect={() => selectedSource && actions.onFitSource(selectedSource)}><Move size={14} />Fit to Canvas</ContextMenu.Item>
      <ContextMenu.Item disabled={!selectedSource || selectedSource.locked || !supportsSourceTransform(selectedSource)} onSelect={() => selectedSource && actions.onCenterSource(selectedSource)}><Move size={14} />Center</ContextMenu.Item>
      <ContextMenu.Item disabled={!selectedSource || selectedSource.locked || !supportsSourceTransform(selectedSource)} onSelect={() => selectedSource && actions.onStretchSource(selectedSource)}><Move size={14} />Stretch to Canvas</ContextMenu.Item>
      <ContextMenu.Item disabled={!selectedSource || selectedSource.locked || !supportsSourceTransform(selectedSource)} onSelect={() => selectedSource && actions.onResetTransform(selectedSource)}><Move size={14} />Reset Transform</ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item disabled={!selectedSource} onSelect={actions.onRemoveSelectedSource}><X size={14} />Delete Source</ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item onSelect={onHide}>Hide Sources</ContextMenu.Item>
    </DropdownMenu>
  );
}

/** The Sources header's "+" menu listing every source kind that can be added. */
export function AddSourceMenu({ open, onOpenChange, triggerRef, menu }: {
  open: boolean;
  onOpenChange: Dispatch<SetStateAction<boolean>>;
  triggerRef: TriggerRef;
  menu: AddSourceMenuActions;
}) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} className="source-menu" align="end" sideOffset={6} label="Add source"
      trigger={<Button.Icon ref={triggerRef} variant="ghost" size="sm" label="Add source"><Plus size={16} /></Button.Icon>}>
      <div className="menu-label">Capture</div>
      <ContextMenu.Item onSelect={() => menu.onOpenCapturePicker('screen')}><Monitor size={15} />Display Capture</ContextMenu.Item>
      <ContextMenu.Item onSelect={() => menu.onOpenCapturePicker('window')}><Grid2X2 size={15} />Window Capture</ContextMenu.Item>
      {menu.desktopAudioMode !== 'unavailable' && <ContextMenu.Item onSelect={() => menu.desktopAudioMode === 'system-tap' ? menu.onAddSystemAudioCapture() : menu.onOpenCapturePicker('audio')}><Headphones size={15} />Audio Output Capture</ContextMenu.Item>}
      {menu.applicationAudioSupported && <ContextMenu.Item onSelect={() => menu.onOpenApplicationAudioPicker()}><Headphones size={15} />Application Audio Capture</ContextMenu.Item>}
      <ContextMenu.Item onSelect={menu.onAddCamera}><Webcam size={15} />Video Capture Device</ContextMenu.Item>
      <ContextMenu.Item onSelect={menu.onAddMicrophone}><Mic size={15} />Audio Input Capture</ContextMenu.Item>
      {menu.onAddNdi && <ContextMenu.Item onSelect={menu.onAddNdi}><Globe size={15} />NDI Source</ContextMenu.Item>}
      <div className="menu-label menu-label-separator">Media</div>
      <ContextMenu.Item onSelect={() => menu.onAddMedia('image')}><ImageIcon size={15} />Image</ContextMenu.Item>
      <ContextMenu.Item onSelect={menu.onAddSlideshow}><Images size={15} />Image Slideshow</ContextMenu.Item>
      <ContextMenu.Item onSelect={menu.onAddPresentation}><Presentation size={15} />Presentation</ContextMenu.Item>
      <ContextMenu.Item onSelect={() => menu.onAddMedia('video')}><FileVideo size={15} />Media Source</ContextMenu.Item>
      <ContextMenu.Item onSelect={() => menu.onAddMedia('audio')}><FileAudio size={15} />Audio File</ContextMenu.Item>
      <ContextMenu.Item onSelect={menu.onOpenBrowserDialog}><Globe size={15} />Browser Source</ContextMenu.Item>
      <div className="menu-label menu-label-separator">Graphics</div>
      <ContextMenu.Item onSelect={menu.onAddText}><Type size={15} />Text</ContextMenu.Item>
      <ContextMenu.Item onSelect={menu.onAddColor}><Layers2 size={15} />Color Source</ContextMenu.Item>
      {menu.referenceableScenes.length > 0 && <>
        <div className="menu-label menu-label-separator">Composition</div>
        {menu.referenceableScenes.map((scene) => <ContextMenu.Item key={scene.id} onSelect={() => menu.onAddSceneReference(scene)}><PanelsTopLeft size={15} />{scene.name}</ContextMenu.Item>)}
      </>}
    </DropdownMenu>
  );
}
