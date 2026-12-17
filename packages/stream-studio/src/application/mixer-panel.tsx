import { captureAudioEnabledForMixer } from './mixer-sources';
import { MixerDock, type MixerDockProps } from '../docks/mixer-dock';
import { getVisibleSourceIdsForScenes } from '@lumacast/stream-model';
import { useWorkbenchContext } from './workbench-context';

type ConnectedMixerDockProps = Partial<Pick<MixerDockProps, 'style' | 'divider' | 'resizer' | 'onHide' | 'onOpenSourceProperties' | 'chrome'>>;

/**
 * The audio mixer wired to the workbench context: what is on air first, then what only Preview has, and every audio
 * source for Advanced Audio.
 */
export function ConnectedMixerDock({ style, divider, resizer, onHide, onOpenSourceProperties, chrome }: ConnectedMixerDockProps) {
  const { platform, features, runtime, actions } = useWorkbenchContext();
  const { project, activeScene, liveScene, allSources, visibleDraftSourceIds, editorMeterLevels } = runtime;
  const { sources } = features;
  const programIds = getVisibleSourceIdsForScenes(project.scenes, [liveScene.id]);
  const previewIds = getVisibleSourceIdsForScenes(project.scenes, [activeScene.id]);
  const leafSources = allSources.filter((source) => source.kind !== 'group' && source.kind !== 'scene');
  const mixerSources = [
    ...leafSources.filter((source) => programIds.has(source.id)),
    ...leafSources.filter((source) => previewIds.has(source.id) && !programIds.has(source.id)),
  ];
  const allAudioSources = allSources.filter((source) => visibleDraftSourceIds.has(source.id) && captureAudioEnabledForMixer(source, platform));
  return <MixerDock
    style={style}
    divider={divider}
    resizer={resizer}
    onHide={onHide}
    onOpenSettings={actions.openSettings}
    activeSourceIds={programIds}
    sources={mixerSources}
    meterLevels={editorMeterLevels}
    onUpdateSourceSettings={sources.updateSourceSettings}
    allAudioSources={allAudioSources}
    onUpdateSourceAudio={sources.updateSourceAudio}
    onOpenSourceProperties={onOpenSourceProperties ?? actions.openSourceProperties}
    chrome={chrome}
  />;
}
