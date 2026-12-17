import { captureAudioEnabledForMixer } from './mixer-sources';
import { MixerDock, type MixerDockProps } from '../docks/mixer-dock';
import { getVisibleSourceIdsForScenes } from '@lumacast/stream-model';
import { useWorkbenchContext } from './workbench-context';

type ConnectedMixerDockProps = Partial<Pick<MixerDockProps, 'style' | 'divider' | 'resizer' | 'onHide' | 'chrome'>>;

/** The audio mixer wired to the workbench context: the active scene's channels, and every audio source for Advanced Audio. */
export function ConnectedMixerDock({ style, divider, resizer, onHide, chrome }: ConnectedMixerDockProps) {
  const { platform, features, runtime, actions } = useWorkbenchContext();
  const { project, activeScene, allSources, visibleDraftSourceIds, editorMeterLevels } = runtime;
  const { sources } = features;
  const activeSceneVisibleSourceIds = getVisibleSourceIdsForScenes(project.scenes, [activeScene.id]);
  const activeSceneLeafSources = allSources.filter((source) => activeSceneVisibleSourceIds.has(source.id)
    && source.kind !== 'group' && source.kind !== 'scene');
  const allAudioSources = allSources.filter((source) => visibleDraftSourceIds.has(source.id) && captureAudioEnabledForMixer(source, platform));
  return <MixerDock
    style={style}
    divider={divider}
    resizer={resizer}
    onHide={onHide ?? (() => undefined)}
    onOpenSettings={actions.openSettings}
    staged={project.studioMode}
    studioMode={project.studioMode}
    sources={activeSceneLeafSources}
    meterLevels={editorMeterLevels}
    onUpdateSourceSettings={sources.updateSourceSettings}
    allAudioSources={allAudioSources}
    onUpdateSourceAudio={sources.updateSourceAudio}
    onOpenSourceProperties={actions.openSourceProperties}
    chrome={chrome}
  />;
}
