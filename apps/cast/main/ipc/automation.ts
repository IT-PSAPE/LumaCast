/** Cues, automations, triggers, schedules, slide tags and timers. */
import { type IpcContext } from './context';
import { repoHandlers, stringArg } from './rpc';
import { decodeCueCreateInput, decodeCueUpdateInput, decodeAutomationCreateInput, decodeAutomationUpdateInput, decodePlaybackSchedule, decodeSlideTagAssignInput, decodeSlideTagCreateInput, decodeSlideTagUpdateInput, decodeTimerCreateInput, decodeTimerUpdateInput, decodeTriggerBindingCreateInput } from '@lumacast/protocol';

export function createAutomationHandlers(ctx: Pick<IpcContext, 'repo'>) {
  return repoHandlers(ctx.repo, {
    listCues: [],
    createCue: decodeCueCreateInput,
    updateCue: decodeCueUpdateInput,
    deleteCue: [stringArg('id')],
    listAutomations: [],
    createAutomation: decodeAutomationCreateInput,
    updateAutomation: decodeAutomationUpdateInput,
    deleteAutomation: [stringArg('id')],
    listTriggerBindings: [],
    createTriggerBinding: decodeTriggerBindingCreateInput,
    deleteTriggerBinding: [stringArg('id')],
    listPlaybackSchedules: [],
    savePlaybackSchedule: decodePlaybackSchedule,
    deletePlaybackSchedule: [stringArg('id')],
    listSlideTags: [],
    createSlideTag: decodeSlideTagCreateInput,
    updateSlideTag: decodeSlideTagUpdateInput,
    deleteSlideTag: [stringArg('id')],
    assignSlideTags: decodeSlideTagAssignInput,
    createTimer: decodeTimerCreateInput,
    updateTimer: decodeTimerUpdateInput,
    deleteTimer: [stringArg('id')],
    setAutomationOrder: [stringArg('automationId'), { name: 'newOrder', kind: 'number' }],
  });
}
