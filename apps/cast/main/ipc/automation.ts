/** Cues, automations, triggers, schedules, slide tags and timers. */
import { type IpcContext } from './context';
import { defineHandlers, rpcContext } from './rpc';
import { type PlaybackSchedule } from '@lumacast/automation';
import { type Id } from '@lumacast/kernel';
import { type CueCreateInput, type CueUpdateInput, type AutomationCreateInput, type AutomationUpdateInput, type SlideTagAssignInput, type SlideTagCreateInput, type SlideTagUpdateInput, type TimerCreateInput, type TimerUpdateInput, type TriggerBindingCreateInput, decodeCueCreateInput, decodeCueUpdateInput, decodeAutomationCreateInput, decodeAutomationUpdateInput, decodePlaybackSchedule, decodeSlideTagAssignInput, decodeSlideTagCreateInput, decodeSlideTagUpdateInput, decodeTimerCreateInput, decodeTimerUpdateInput, decodeTriggerBindingCreateInput, expectRpcPrimitiveArgs } from '@lumacast/protocol';

export function createAutomationHandlers(ctx: IpcContext) {
  const { repo } = ctx;
  return defineHandlers({
    listCues: () => repo.listCues(),
    createCue: (_event, input: CueCreateInput) =>
      repo.createCue(decodeCueCreateInput(input, rpcContext('createCue'))),
    updateCue: (_event, input: CueUpdateInput) =>
      repo.updateCue(decodeCueUpdateInput(input, rpcContext('updateCue'))),
    deleteCue: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deleteCue'));
      return repo.deleteCue(id);
    },
    listAutomations: () => repo.listAutomations(),
    createAutomation: (_event, input: AutomationCreateInput) =>
      repo.createAutomation(decodeAutomationCreateInput(input, rpcContext('createAutomation'))),
    updateAutomation: (_event, input: AutomationUpdateInput) =>
      repo.updateAutomation(decodeAutomationUpdateInput(input, rpcContext('updateAutomation'))),
    deleteAutomation: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deleteAutomation'));
      return repo.deleteAutomation(id);
    },
    listTriggerBindings: () => repo.listTriggerBindings(),
    createTriggerBinding: (_event, input: TriggerBindingCreateInput) =>
      repo.createTriggerBinding(decodeTriggerBindingCreateInput(input, rpcContext('createTriggerBinding'))),
    deleteTriggerBinding: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deleteTriggerBinding'));
      return repo.deleteTriggerBinding(id);
    },
    listPlaybackSchedules: () => repo.listPlaybackSchedules(),
    savePlaybackSchedule: (_event, schedule: PlaybackSchedule) =>
      repo.savePlaybackSchedule(decodePlaybackSchedule(schedule, rpcContext('savePlaybackSchedule'))),
    deletePlaybackSchedule: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deletePlaybackSchedule'));
      return repo.deletePlaybackSchedule(id);
    },
    listSlideTags: () => repo.listSlideTags(),
    createSlideTag: (_event, input: SlideTagCreateInput) =>
      repo.createSlideTag(decodeSlideTagCreateInput(input, rpcContext('createSlideTag'))),
    updateSlideTag: (_event, input: SlideTagUpdateInput) =>
      repo.updateSlideTag(decodeSlideTagUpdateInput(input, rpcContext('updateSlideTag'))),
    deleteSlideTag: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deleteSlideTag'));
      return repo.deleteSlideTag(id);
    },
    assignSlideTags: (_event, input: SlideTagAssignInput) =>
      repo.assignSlideTags(decodeSlideTagAssignInput(input, rpcContext('assignSlideTags'))),
    createTimer: (_event, input: TimerCreateInput) =>
      repo.createTimer(decodeTimerCreateInput(input, rpcContext('createTimer'))),
    updateTimer: (_event, input: TimerUpdateInput) =>
      repo.updateTimer(decodeTimerUpdateInput(input, rpcContext('updateTimer'))),
    deleteTimer: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deleteTimer'));
      return repo.deleteTimer(id);
    },
    setAutomationOrder: (_event, automationId: Id, newOrder: number) => {
      expectRpcPrimitiveArgs(
        [automationId, newOrder],
        [{ name: 'automationId', kind: 'string' }, { name: 'newOrder', kind: 'number' }],
        rpcContext('setAutomationOrder'),
      );
      return repo.setAutomationOrder(automationId, newOrder);
    },
  });
}
