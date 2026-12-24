import { useEffect, useMemo, useState } from 'react';
import { Input, NumberField, SegmentedControl, Select, TagInput, Textarea, TextField, ToggleGroup } from '@lumacast/ui';
import {
  createDefaultZoomMeetingSetup, fromWallTime, ZOOM_AGENDA_LENGTH, ZOOM_MAX_DURATION_MINUTES, ZOOM_MAX_OCCURRENCES, ZOOM_PASSCODE_LENGTH, ZOOM_TOPIC_LENGTH,
  type StreamAPI, type StreamServiceSettings, type ZoomArrival, type ZoomAudio, type ZoomMeetingDetails, type ZoomMeetingSetup, type ZoomRegistration, type ZoomRepeat, type ZoomSeriesEnd,
} from '@lumacast/stream-model';
import { providerErrorMessage } from '../../shared/provider-error';
import { ROW_CONTROL, SetupDialog, SetupEssentials, SetupField, SetupRow, SetupSection, SetupSections, SetupStart, SetupSwitch, useSetupProblems, type SetupFailure, type SetupProblems } from './setup-dialog';
import { addDays, computerTimeZone, createPasscode, describeJoining, describeKeeping, describeSound, nextStart, weekdayOf, WEEKDAYS } from './setup-text';
import type { ZoomChannel } from './use-zoom-channel';

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];
const CUSTOM = 0;
const REPEATS = [
  { value: 'none:1', label: 'Does not repeat' },
  { value: 'daily:1', label: 'Every day' },
  { value: 'weekly:1', label: 'Every week' },
  { value: 'weekly:2', label: 'Every 2 weeks' },
  { value: 'monthly:1', label: 'Every month' },
  { value: 'no-fixed-time:1', label: 'No set time' },
];
const ARRIVALS: ReadonlyArray<{ value: ZoomArrival; label: string }> = [
  { value: 'start', label: 'Join once it starts' },
  { value: 'early-5', label: 'Up to 5 minutes early' },
  { value: 'early-10', label: 'Up to 10 minutes early' },
  { value: 'early-15', label: 'Up to 15 minutes early' },
  { value: 'any-time', label: 'Any time' },
];

export interface ZoomMeetingDialogProps {
  api: StreamAPI;
  channel: ZoomChannel;
  settings: StreamServiceSettings;
}

/** The New and Edit Zoom Meeting dialogs. The channel decides which one is open. */
export function ZoomMeetingDialog({ channel, ...props }: ZoomMeetingDialogProps) {
  // The meeting being edited stays the same one, whatever is selected behind the dialog.
  const [editing, setEditing] = useState('');
  if (channel.dialog === 'edit' && !editing) setEditing(props.settings.zoom.selectedMeetingId);
  if (channel.dialog !== 'edit' && editing) setEditing('');
  if (channel.dialog === 'create') return <MeetingForm key="create" {...props} channel={channel} meetingId={null} />;
  return channel.dialog === 'edit' && editing ? <MeetingForm key={editing} {...props} channel={channel} meetingId={editing} /> : null;
}

function initialSetup(last: ZoomMeetingSetup | null): ZoomMeetingSetup {
  const setup = last ?? { ...createDefaultZoomMeetingSetup(), timeZone: computerTimeZone() };
  const startTime = nextStart(setup.startTime, setup.timeZone);
  const moved = last?.startTime ? Math.round((Date.parse(`${startTime.slice(0, 10)}T00:00Z`) - Date.parse(`${last.startTime.slice(0, 10)}T00:00Z`)) / 86_400_000) : 0;
  return { ...setup, startTime, endDate: setup.endDate ? addDays(setup.endDate, moved) : '', passcode: createPasscode() };
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

function timeZoneChoices(current: string): Array<{ id: string; label: string }> {
  const ids = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC', current]);
  const now = Date.now();
  return [...ids].map((id) => {
    const city = id.split('/').at(-1)!.replaceAll('_', ' ');
    const offset = new Intl.DateTimeFormat(undefined, { timeZone: id, timeZoneName: 'short' }).formatToParts(now).find((part) => part.type === 'timeZoneName')?.value ?? '';
    return { id, label: offset && offset !== city ? `${city} (${offset})` : city };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

function setupProblems(setup: ZoomMeetingSetup, before: ZoomMeetingSetup | null): SetupProblems {
  const fixedTime = setup.repeat !== 'no-fixed-time';
  const start = fromWallTime(setup.startTime, setup.timeZone);
  const startUnchanged = before !== null && before.startTime === setup.startTime && before.timeZone === setup.timeZone && before.repeat === setup.repeat;
  const repeats = fixedTime && setup.repeat !== 'none';
  return [
    ...(setup.topic.trim() ? [] : [{ field: 'topic', message: 'Enter a topic' }]),
    ...(!fixedTime || startUnchanged || start > Date.now() ? [] : [{ field: 'start', message: 'Choose a date in the future' }]),
    ...(setup.repeat === 'weekly' && setup.weekdays.length === 0 ? [{ field: 'weekdays', message: 'Choose at least one day' }] : []),
    ...(repeats && setup.ends === 'date' && !(setup.endDate >= setup.startTime.slice(0, 10)) ? [{ field: 'endDate', message: 'Choose a date after the first meeting' }] : []),
    ...(/^[\x21-\x7e]*$/.test(setup.passcode) ? [] : [{ field: 'passcode', section: 'joining', message: 'Use letters, numbers or symbols, without spaces' }]),
    ...(setup.alternativeHosts.every((host) => /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+$/.test(host)) ? [] : [{ field: 'alternativeHosts', section: 'joining', message: 'Enter full email addresses' }]),
  ];
}

function MeetingForm({ api, channel, settings, meetingId }: ZoomMeetingDialogProps & { meetingId: string | null }) {
  const [series, setSeries] = useState(() => initialSetup(meetingId ? null : settings.zoom.lastMeeting));
  /** One date of a repeating meeting, edited apart from the rest. */
  const [single, setSingle] = useState<ZoomMeetingSetup | null>(null);
  const [scope, setScope] = useState<'one' | 'all'>('one');
  const [loaded, setLoaded] = useState<ZoomMeetingDetails | null>(null);
  const [customDuration, setCustomDuration] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SetupFailure | null>(null);
  const [reload, setReload] = useState(0);
  const loading = meetingId !== null && !loaded;
  const one = scope === 'one' && single !== null;
  const setup = one ? single : series;
  const before = loaded ? (one ? loaded.series?.next ?? null : loaded.setup) : null;

  useEffect(() => {
    if (!meetingId) return;
    let current = true;
    setFailure(null);
    api.getZoomMeeting(meetingId).then((details) => {
      if (!current) return;
      setLoaded(details);
      setSeries(details.setup);
      // With one date left there is nothing to choose between.
      setSingle(details.series && details.series.count > 1 ? details.series.next : null);
    }, (error: unknown) => {
      if (current) setFailure({ title: 'Zoom did not open the meeting', reason: providerErrorMessage('Zoom', error, 'Try again in a moment.') });
    });
    return () => { current = false; };
  }, [api, meetingId, reload]);

  const { body, sections, setSections, problem, check } = useSetupProblems(setupProblems(setup, before));

  function update(patch: Partial<ZoomMeetingSetup>): void {
    const apply = (current: ZoomMeetingSetup) => ({ ...current, ...patch });
    if (one) setSingle((current) => current && apply(current));
    else setSeries(apply);
  }

  function changeStart(startTime: string): void {
    const day = weekdayOf(startTime);
    // A meeting on one day a week moves with its date.
    const follows = !one && setup.repeat === 'weekly' && Number.isInteger(day) && setup.weekdays.length === 1 && setup.weekdays[0] === weekdayOf(setup.startTime);
    update({ startTime, ...(follows ? { weekdays: [day] } : {}) });
  }

  function changeRepeat(value: string): void {
    const [repeat, interval] = value.split(':') as [ZoomRepeat, string];
    const day = weekdayOf(setup.startTime);
    update({
      repeat, repeatInterval: Number(interval),
      ...(repeat === 'weekly' && setup.weekdays.length === 0 && Number.isInteger(day) ? { weekdays: [day] } : {}),
      ...(repeat !== 'none' && repeat !== 'no-fixed-time' && !setup.endDate && setup.startTime ? { endDate: addDays(setup.startTime.slice(0, 10), 84) } : {}),
    });
  }

  async function submit(): Promise<void> {
    if (loading) { setReload((count) => count + 1); return; }
    if (!check()) return;
    const next = { ...setup, topic: setup.topic.trim(), agenda: setup.agenda.trim() };
    setBusy(true);
    setFailure(null);
    try {
      if (meetingId && before) await channel.updateMeeting(meetingId, { setup: next, previous: before, occurrenceId: one ? loaded?.series?.occurrenceId ?? null : null });
      else await channel.createMeeting(next);
    } catch (error) {
      setFailure({ title: meetingId ? 'Zoom did not save the meeting' : 'Zoom did not create the meeting', reason: providerErrorMessage('Zoom', error, 'Try again in a moment.') });
    } finally {
      setBusy(false);
    }
  }

  const fixedTime = setup.repeat !== 'no-fixed-time';
  const repeats = !one && fixedTime && setup.repeat !== 'none';
  const repeatValue = `${setup.repeat}:${setup.repeatInterval}`;
  const repeatChoices = REPEATS.some((choice) => choice.value === repeatValue) || setup.repeat === 'none' || !fixedTime
    ? REPEATS
    : [...REPEATS, { value: repeatValue, label: `Every ${setup.repeatInterval} ${{ daily: 'days', weekly: 'weeks', monthly: 'months' }[setup.repeat as 'daily' | 'weekly' | 'monthly']}` }];
  const zones = useMemo(() => timeZoneChoices(setup.timeZone), [setup.timeZone]);
  const showCustomDuration = customDuration || !DURATIONS.includes(setup.durationMinutes);
  // Zoom has no "minutes early" for one date alone; it can only be opened or closed.
  const arrivals = one ? ARRIVALS.filter(({ value }) => value === 'start' || value === (before && before.arrival !== 'start' ? before.arrival : 'any-time')) : ARRIVALS;

  return (
    <SetupDialog
      title={meetingId ? 'Edit Zoom Meeting' : 'New Zoom Meeting'}
      submitLabel={meetingId ? 'Save Changes' : 'Create Meeting'}
      busyLabel={meetingId ? 'Saving…' : 'Creating…'}
      busy={busy}
      loading={loading && !failure}
      failure={failure}
      bodyRef={body}
      onClose={channel.closeDialog}
      onSubmit={() => void submit()}
    >
      {loading ? null : <>
        <SetupEssentials>
          {single ? (
            <SetupField label="Change" hint={one ? 'Topic, repeat, passcode and time zone can only change for all meetings' : undefined}>
              <SegmentedControl fill value={scope} onValueChange={(next) => { setScope(next === 'all' ? 'all' : 'one'); setCustomDuration(false); }}>
                <SegmentedControl.Label value="one" disabled={busy}>This meeting</SegmentedControl.Label>
                <SegmentedControl.Label value="all" disabled={busy}>{loaded?.setup.ends === 'never' ? 'All meetings' : `All ${loaded?.series?.count} meetings`}</SegmentedControl.Label>
              </SegmentedControl>
            </SetupField>
          ) : null}
          <SetupField label="Topic" required locked={one} problem={problem('topic')}>
            <TextField maxLength={ZOOM_TOPIC_LENGTH} disabled={busy || one} value={setup.topic} onValueChange={(topic) => update({ topic })} />
          </SetupField>
          <SetupField label="Agenda">
            <Textarea rows={3} maxLength={ZOOM_AGENDA_LENGTH} disabled={busy} placeholder="What the meeting is about" value={setup.agenda} onValueChange={(agenda) => update({ agenda })} />
          </SetupField>
          <div className="grid grid-cols-3 gap-4">
            <SetupStart value={setup.startTime} disabled={busy || !fixedTime} required={fixedTime} problem={problem('start')} onChange={changeStart} />
            <SetupField label="Duration">
              <Select
                disabled={busy || !fixedTime}
                value={showCustomDuration ? CUSTOM : setup.durationMinutes}
                onValueChange={(durationMinutes) => {
                  setCustomDuration(durationMinutes === CUSTOM);
                  if (durationMinutes !== CUSTOM) update({ durationMinutes });
                }}
              >
                {DURATIONS.map((minutes) => <Select.Option key={minutes} value={minutes}>{formatDuration(minutes)}</Select.Option>)}
                <Select.Option value={CUSTOM}>Custom</Select.Option>
              </Select>
              {showCustomDuration ? (
                <NumberField aria-label="Custom duration" min={1} max={ZOOM_MAX_DURATION_MINUTES} step={5} precision={0} disabled={busy || !fixedTime} value={setup.durationMinutes} onValueChange={(durationMinutes) => update({ durationMinutes })}>
                  <span className="pointer-events-none shrink-0 select-none text-tertiary">min</span>
                </NumberField>
              ) : null}
            </SetupField>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <SetupField label="Repeats" locked={one}>
              <Select disabled={busy || one} value={fixedTime && setup.repeat !== 'none' ? repeatValue : `${setup.repeat}:1`} onValueChange={changeRepeat}>
                {repeatChoices.map(({ value, label }) => <Select.Option key={value} value={value}>{label}</Select.Option>)}
              </Select>
            </SetupField>
            <SetupField label="Time zone" locked={one}>
              <Select disabled={busy || one || !fixedTime} value={setup.timeZone} onValueChange={(timeZone) => update({ timeZone })}>
                {zones.map(({ id, label }) => <Select.Option key={id} value={id} textValue={label}>{label}</Select.Option>)}
              </Select>
            </SetupField>
          </div>
          {repeats ? (
            <div className="grid grid-cols-2 gap-4">
              {setup.repeat === 'weekly' ? (
                <SetupField label="On" problem={problem('weekdays')}>
                  <ToggleGroup aria-label="Days of the week" className="gap-1" value={setup.weekdays.map(String)} onValueChange={(days) => update({ weekdays: days.map(Number).sort((a, b) => a - b) })}>
                    {WEEKDAYS.map((day, index) => <ToggleGroup.Button key={day} value={String(index)} label={day} variant="default" disabled={busy} className="w-7 px-0">{day.charAt(0)}</ToggleGroup.Button>)}
                  </ToggleGroup>
                </SetupField>
              ) : null}
              <div className="grid grid-cols-2 gap-4">
                <SetupField label="Ends" className={setup.ends === 'never' ? 'col-span-2' : undefined}>
                  <Select disabled={busy} value={setup.ends} onValueChange={(ends: ZoomSeriesEnd) => update({ ends })}>
                    <Select.Option value="never">Never</Select.Option>
                    <Select.Option value="date">On a date</Select.Option>
                    <Select.Option value="count">After</Select.Option>
                  </Select>
                </SetupField>
                {setup.ends === 'count' ? (
                  <SetupField label="Meetings" hint={`Up to ${ZOOM_MAX_OCCURRENCES} meetings`}>
                    <NumberField min={1} max={ZOOM_MAX_OCCURRENCES} step={1} precision={0} disabled={busy} value={setup.endCount} onValueChange={(endCount) => update({ endCount })} />
                  </SetupField>
                ) : setup.ends === 'date' ? (
                  <SetupField label="End date" problem={problem('endDate')}>
                    <Input type="date" className="w-full" disabled={busy} value={setup.endDate} onChange={(event) => update({ endDate: event.target.value })} />
                  </SetupField>
                ) : null}
              </div>
            </div>
          ) : null}
        </SetupEssentials>
        <SetupSections open={sections} onOpenChange={setSections}>
          <SetupSection value="joining" title="Joining" summary={describeJoining(setup)}>
            <SetupRow label="Passcode" locked={one} problem={problem('passcode')} hint="Up to 10 letters, numbers or symbols">
              <TextField className={ROW_CONTROL} maxLength={ZOOM_PASSCODE_LENGTH} autoComplete="off" disabled={busy || one} value={setup.passcode} onValueChange={(passcode) => update({ passcode })} />
            </SetupRow>
            <SetupRow label="When people arrive">
              <Select className={ROW_CONTROL} disabled={busy} value={setup.arrival} onValueChange={(arrival: ZoomArrival) => update({ arrival })}>
                {arrivals.map(({ value, label }) => <Select.Option key={value} value={value}>{label}</Select.Option>)}
              </Select>
            </SetupRow>
            <SetupSwitch label="Signed-in Zoom users only" locked={one} hint="People without a Zoom account cannot join" checked={setup.signedInOnly} disabled={busy} onChange={(signedInOnly) => update({ signedInOnly })} />
            <SetupRow label="Registration" locked={one} hint="Needs a licensed Zoom host">
              <Select className={ROW_CONTROL} disabled={busy || one} value={setup.registration} onValueChange={(registration: ZoomRegistration) => update({ registration })}>
                <Select.Option value="none">Not needed</Select.Option>
                <Select.Option value="automatic">Approve everyone</Select.Option>
                <Select.Option value="manual">Approve one by one</Select.Option>
              </Select>
            </SetupRow>
            <SetupField label="Alternative hosts" locked={one} problem={problem('alternativeHosts')} hint="Licensed people on the same Zoom account, who can start the meeting for you">
              <TagInput splitOnSpace maxLength={254} disabled={busy || one} placeholder="name@example.com" value={setup.alternativeHosts} onValueChange={(alternativeHosts) => update({ alternativeHosts })} />
            </SetupField>
          </SetupSection>
          <SetupSection value="sound" title="Sound and video" summary={describeSound(setup)}>
            <SetupSwitch label="Mute people when they join" hint="They can unmute themselves" checked={setup.muteOnEntry} disabled={busy} onChange={(muteOnEntry) => update({ muteOnEntry })} />
            <SetupSwitch label="Start with people’s video on" hint="They can turn it off" checked={setup.participantVideo} disabled={busy} onChange={(participantVideo) => update({ participantVideo })} />
            <SetupRow label="Join sound by" locked={one}>
              <Select className={ROW_CONTROL} disabled={busy || one} value={setup.audio} onValueChange={(audio: ZoomAudio) => update({ audio })}>
                <Select.Option value="both">Computer or phone</Select.Option>
                <Select.Option value="voip">Computer only</Select.Option>
                <Select.Option value="telephony">Phone only</Select.Option>
              </Select>
            </SetupRow>
          </SetupSection>
          <SetupSection value="recording" title="Recording and chat" summary={describeKeeping(setup)}>
            <SetupSwitch label="Record to the Zoom cloud" hint="Needs a paid Zoom plan. To record on this computer, use the Recording channel." checked={setup.cloudRecording} disabled={busy} onChange={(cloudRecording) => update({ cloudRecording })} />
            <SetupSwitch label="Keep the chat after the meeting" locked={one} hint="People can carry on talking in Zoom" checked={setup.keepChat} disabled={busy} onChange={(keepChat) => update({ keepChat })} />
          </SetupSection>
        </SetupSections>
      </>}
    </SetupDialog>
  );
}
