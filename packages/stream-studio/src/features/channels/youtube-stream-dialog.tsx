import { useEffect, useMemo, useState } from 'react';
import { Button, SegmentedControl, Select, TagInput, Textarea, TextField } from '@lumacast/ui';
import {
  createDefaultYouTubeStreamDraft, fromWallTime, toWallTime, YOUTUBE_DESCRIPTION_LENGTH, YOUTUBE_TAGS_LENGTH, YOUTUBE_TITLE_LENGTH, youtubeTagsLength,
  type StreamAPI, type StreamServiceSettings, type YouTubeLatency, type YouTubePrivacy, type YouTubeStreamDetails, type YouTubeStreamDraft,
  type YouTubeStreamOptions, type YouTubeStreamPart, type YouTubeThumbnail,
} from '@lumacast/stream-model';
import { describeProblem, type Problem } from '../../shared/problem';
import { providerErrorMessage } from '../../shared/provider-error';
import { ROW_CONTROL, SetupDialog, SetupEssentials, SetupField, SetupRow, SetupSection, SetupSections, SetupStart, SetupSwitch, useSetupProblems, type SetupFailure, type SetupProblems } from './setup-dialog';
import { computerTimeZone, describePlayback, describeStartAndStop, describeStreamDetails, nextStart } from './setup-text';
import type { YouTubeChannel } from './use-youtube-channel';
import { YouTubeThumbnailField } from './youtube-thumbnail-field';

const LOCKED_HINT = 'Can’t change while live';
const NO_OPTIONS: YouTubeStreamOptions = { categories: [], playlists: [] };
const LANGUAGES = [
  'af', 'am', 'ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'en-GB', 'en-US', 'es', 'es-419', 'et', 'fa', 'fi', 'fil', 'fr', 'fr-CA', 'gu', 'ha', 'he', 'hi', 'hr',
  'hu', 'id', 'ig', 'it', 'ja', 'km', 'kn', 'ko', 'lt', 'lv', 'ml', 'mr', 'ms', 'my', 'ne', 'nl', 'no', 'pa', 'pl', 'pt', 'pt-BR', 'ro', 'ru', 'rw', 'si', 'sk', 'sl', 'sn', 'so',
  'sq', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'vi', 'xh', 'yo', 'zh-Hans', 'zh-Hant', 'zu',
];

export interface YouTubeStreamDialogProps {
  api: StreamAPI;
  channel: YouTubeChannel;
  settings: StreamServiceSettings;
}

/** The New and Edit YouTube Stream dialogs. The channel decides which one is open. */
export function YouTubeStreamDialog({ channel, ...props }: YouTubeStreamDialogProps) {
  // The stream being edited stays the same one, whatever is selected behind the dialog.
  const [editing, setEditing] = useState('');
  if (channel.dialog === 'edit' && !editing) setEditing(props.settings.youtube.broadcastId);
  if (channel.dialog !== 'edit' && editing) setEditing('');
  if (channel.dialog === 'create') return <StreamForm key="create" {...props} channel={channel} broadcastId={null} />;
  return channel.dialog === 'edit' && editing ? <StreamForm key={editing} {...props} channel={channel} broadcastId={editing} /> : null;
}

function initialDraft(last: YouTubeStreamDraft | null): YouTubeStreamDraft {
  // The picture is added once the host has read it back.
  return last ? { ...last, thumbnailId: '' } : createDefaultYouTubeStreamDraft();
}

function languageName(code: string): string {
  try { return new Intl.DisplayNames(undefined, { type: 'language' }).of(code) ?? code; } catch { return code; }
}

function StreamForm({ api, channel, settings, broadcastId }: YouTubeStreamDialogProps & { broadcastId: string | null }) {
  const timeZone = computerTimeZone();
  const last = settings.youtube.lastStream;
  const [draft, setDraft] = useState(() => initialDraft(broadcastId ? null : last));
  const [start, setStart] = useState(() => {
    const lastStart = Date.parse(last?.scheduledStartTime ?? '');
    return nextStart(Number.isFinite(lastStart) ? toWallTime(lastStart, timeZone) : '', timeZone);
  });
  const [thumbnail, setThumbnail] = useState<YouTubeThumbnail | null>(null);
  const [options, setOptions] = useState<YouTubeStreamOptions | null>(null);
  const [optionsFailed, setOptionsFailed] = useState(false);
  const [loaded, setLoaded] = useState<YouTubeStreamDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<(SetupFailure & { link?: Problem['link'] }) | null>(null);
  const [reload, setReload] = useState(0);
  const link = failure?.link;
  const loading = broadcastId !== null && !loaded;
  const started = loaded?.started ?? false;
  const lastPlaylistId = last?.playlistId ?? '';

  useEffect(() => {
    let current = true;
    void api.getYouTubeStreamOptions().then((next) => { if (current) setOptions(next); }, () => { if (current) setOptionsFailed(true); });
    return () => { current = false; };
  }, [api]);

  useEffect(() => {
    if (broadcastId || !last?.thumbnailId) return;
    let current = true;
    void api.getLastYouTubeThumbnail().then((picture) => { if (current && picture) setThumbnail((chosen) => chosen ?? picture); }, () => undefined);
    return () => { current = false; };
    // Read once: the settings change as soon as this stream is created.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, broadcastId]);

  useEffect(() => {
    if (!broadcastId) return;
    let current = true;
    setFailure(null);
    api.getYouTubeStream(broadcastId, lastPlaylistId).then((details) => {
      if (!current) return;
      setLoaded(details);
      setDraft(details.draft);
      setStart(toWallTime(Date.parse(details.draft.scheduledStartTime) || Date.now(), timeZone));
    }, (error: unknown) => {
      if (current) setFailure({ title: 'YouTube did not open the stream', reason: providerErrorMessage('YouTube', error, 'Try again in a moment.') });
    });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the last playlist is only a hint for this one read
  }, [api, broadcastId, reload, timeZone]);

  const startTimestamp = fromWallTime(start, timeZone);
  const loadedStart = loaded ? Date.parse(loaded.draft.scheduledStartTime) : Number.NaN;
  const startUnchanged = Number.isFinite(loadedStart) && start === toWallTime(loadedStart, timeZone);
  const tagsLength = youtubeTagsLength(draft.tags);
  const problems: SetupProblems = [
    ...(draft.title.trim() ? [] : [{ field: 'title', message: 'Enter a title' }]),
    ...(startUnchanged || startTimestamp > Date.now() ? [] : [{ field: 'start', message: 'Choose a date in the future' }]),
    ...(draft.madeForKids === null ? [{ field: 'audience', message: 'Choose one. YouTube needs this answer' }] : []),
    ...(tagsLength > YOUTUBE_TAGS_LENGTH ? [{ field: 'tags', section: 'details', message: `Remove some tags. YouTube takes ${YOUTUBE_TAGS_LENGTH} characters in all` }] : []),
  ];
  const { body, sections, setSections, problem, check } = useSetupProblems(problems);
  const update = (patch: Partial<YouTubeStreamDraft>) => setDraft((current) => ({ ...current, ...patch }));

  async function submit(): Promise<void> {
    if (loading) { setReload((count) => count + 1); return; }
    if (!check()) return;
    const next: YouTubeStreamDraft = {
      ...draft, title: draft.title.trim(), description: draft.description.trim(), thumbnailId: thumbnail?.id ?? '',
      scheduledStartTime: startUnchanged && loaded ? loaded.draft.scheduledStartTime : new Date(startTimestamp).toISOString(),
    };
    setBusy(true);
    setFailure(null);
    try {
      if (!broadcastId || !loaded) { await channel.createStream(next); return; }
      const before = loaded.draft;
      const videoKeys = ['categoryId', 'tags', 'language', 'paidPromotion', 'alteredContent', 'madeForKids', 'embedding'] as const;
      const parts: YouTubeStreamPart[] = [
        ...(videoKeys.some((key) => JSON.stringify(next[key]) !== JSON.stringify(before[key])) ? ['details' as const] : []),
        ...(next.thumbnailId ? ['thumbnail' as const] : []),
        ...(next.playlistId !== before.playlistId ? ['playlist' as const] : []),
      ];
      await channel.updateStream(broadcastId, next, parts, before.playlistId);
    } catch (error) {
      const reason = providerErrorMessage('YouTube', error, 'Try again in a moment.');
      const { title, description, link } = describeProblem(reason);
      setFailure({
        title: broadcastId ? 'YouTube did not save the stream' : 'YouTube did not create the stream',
        reason: link ? [title, description].filter(Boolean).join('. ') : reason, link,
      });
    } finally {
      setBusy(false);
    }
  }

  const { categories, playlists } = options ?? NO_OPTIONS;
  const languages = useMemo(() => {
    const codes = draft.language && !LANGUAGES.includes(draft.language) ? [...LANGUAGES, draft.language] : LANGUAGES;
    return codes.map((code) => ({ code, name: languageName(code) })).sort((a, b) => a.name.localeCompare(b.name));
  }, [draft.language]);
  const choicePlaceholder = optionsFailed ? 'Could not load' : options ? undefined : 'Loading…';
  const lockedHint = started ? LOCKED_HINT : undefined;

  return (
    <SetupDialog
      title={broadcastId ? 'Edit YouTube Stream' : 'New YouTube Stream'}
      submitLabel={broadcastId ? 'Save Changes' : 'Create Stream'}
      busyLabel={broadcastId ? 'Saving…' : 'Creating…'}
      busy={busy}
      loading={loading && !failure}
      failure={failure}
      failureAction={link ? <Button onClick={() => void api.openExternal(link.url)}>{link.label}</Button> : null}
      bodyRef={body}
      onClose={channel.closeDialog}
      onSubmit={() => void submit()}
    >
      {loading ? null : <>
        <SetupEssentials>
          <SetupField label="Title" required problem={problem('title')}>
            <TextField maxLength={YOUTUBE_TITLE_LENGTH} disabled={busy} value={draft.title} onValueChange={(title) => update({ title })} />
          </SetupField>
          <SetupField label="Description">
            <Textarea rows={3} maxLength={YOUTUBE_DESCRIPTION_LENGTH} disabled={busy} placeholder="What viewers will see under the video" value={draft.description} onValueChange={(description) => update({ description })} />
          </SetupField>
          <div className="grid grid-cols-2 gap-4">
            <SetupStart value={start} disabled={busy} locked={started} lockedHint={LOCKED_HINT} problem={problem('start')} onChange={setStart} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <SetupField label="Privacy">
              <SegmentedControl fill value={draft.privacy} onValueChange={(privacy) => update({ privacy: privacy as YouTubePrivacy })}>
                <SegmentedControl.Label value="public" disabled={busy}>Public</SegmentedControl.Label>
                <SegmentedControl.Label value="unlisted" disabled={busy}>Unlisted</SegmentedControl.Label>
                <SegmentedControl.Label value="private" disabled={busy}>Private</SegmentedControl.Label>
              </SegmentedControl>
            </SetupField>
            <SetupField label="Audience" required problem={problem('audience')}>
              <SegmentedControl fill value={draft.madeForKids === null ? '' : draft.madeForKids ? 'kids' : 'general'} onValueChange={(audience) => update({ madeForKids: audience === 'kids' })}>
                <SegmentedControl.Label value="general" disabled={busy} className="whitespace-nowrap">Not made for kids</SegmentedControl.Label>
                <SegmentedControl.Label value="kids" disabled={busy} className="whitespace-nowrap">Made for kids</SegmentedControl.Label>
              </SegmentedControl>
            </SetupField>
          </div>
          <YouTubeThumbnailField api={api} value={thumbnail} currentUrl={loaded?.thumbnailUrl} disabled={busy} onChange={setThumbnail} />
        </SetupEssentials>
        <SetupSections open={sections} onOpenChange={setSections}>
          <SetupSection value="details" title="Details" summary={describeStreamDetails(draft, categories, playlists, broadcastId === null || Boolean(lastPlaylistId))}>
            <SetupRow label="Category">
              <Select className={ROW_CONTROL} disabled={busy || !options} placeholder={choicePlaceholder} value={options ? draft.categoryId : null} onValueChange={(categoryId) => update({ categoryId: categoryId ?? '' })}>
                {/* YouTube always keeps a category once a stream has one. */}
                {loaded?.draft.categoryId ? null : <Select.Option value="">No category</Select.Option>}
                {categories.map((choice) => <Select.Option key={choice.id} value={choice.id}>{choice.title}</Select.Option>)}
              </Select>
            </SetupRow>
            <SetupRow label="Playlist">
              <Select className={ROW_CONTROL} disabled={busy || !options} placeholder={choicePlaceholder} value={options ? draft.playlistId : null} onValueChange={(playlistId) => update({ playlistId: playlistId ?? '' })}>
                <Select.Option value="">{broadcastId && !loaded?.draft.playlistId ? 'Don’t add to a playlist' : 'No playlist'}</Select.Option>
                {playlists.map((choice) => <Select.Option key={choice.id} value={choice.id}>{choice.title}</Select.Option>)}
              </Select>
            </SetupRow>
            <SetupField label="Tags" problem={problem('tags')} hint={`${tagsLength} of ${YOUTUBE_TAGS_LENGTH} characters. Press Enter or a comma after each one.`}>
              <TagInput value={draft.tags} maxLength={100} disabled={busy} onValueChange={(tags) => update({ tags })} />
            </SetupField>
            <SetupRow label="Language">
              <Select className={ROW_CONTROL} disabled={busy} value={draft.language} onValueChange={(language) => update({ language })}>
                {loaded?.draft.language ? null : <Select.Option value="">Not set</Select.Option>}
                {languages.map(({ code, name }) => <Select.Option key={code} value={code}>{name}</Select.Option>)}
              </Select>
            </SetupRow>
            <SetupSwitch label="Paid promotion" hint="Viewers see a notice when the video starts" checked={draft.paidPromotion} disabled={busy} onChange={(paidPromotion) => update({ paidPromotion })} />
            <SetupSwitch label="Altered or AI content" hint="Turn on if a realistic scene was changed or generated" checked={draft.alteredContent} disabled={busy} onChange={(alteredContent) => update({ alteredContent })} />
          </SetupSection>
          <SetupSection value="playback" title="Playback" summary={describePlayback(draft)}>
            <SetupRow label="Latency" locked={started} hint={lockedHint ?? (draft.latency === 'ultraLow' ? 'Ultra low has no captions and goes up to 1080p.' : 'Normal gives the best picture. Low suits live chat.')}>
              <Select className={ROW_CONTROL} disabled={busy || started} value={draft.latency} onValueChange={(latency: YouTubeLatency) => update({ latency })}>
                <Select.Option value="normal">Normal</Select.Option>
                <Select.Option value="low">Low</Select.Option>
                <Select.Option value="ultraLow">Ultra low</Select.Option>
              </Select>
            </SetupRow>
            <SetupSwitch label="Let viewers rewind" hint="They can pause and go back while you are live" checked={draft.rewind} disabled={busy} onChange={(rewind) => update({ rewind })} />
            <SetupSwitch label="Allow embedding" hint="Other websites can show this stream" checked={draft.embedding} disabled={busy} onChange={(embedding) => update({ embedding })} />
          </SetupSection>
          <SetupSection value="start-stop" title="Start and stop" summary={describeStartAndStop(draft)}>
            <SetupSwitch label="Auto start" locked={started} hint={lockedHint ?? 'YouTube goes live by itself when video arrives, also from another app'} checked={draft.autoStart} disabled={busy} onChange={(autoStart) => update({ autoStart })} />
            <SetupSwitch label="Auto stop" hint="End the stream when video stops arriving, even by accident" checked={draft.autoStop} disabled={busy} onChange={(autoStop) => update({ autoStop })} />
          </SetupSection>
        </SetupSections>
      </>}
    </SetupDialog>
  );
}
