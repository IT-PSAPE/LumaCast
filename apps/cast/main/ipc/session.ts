import {
  SESSION_OFF, decodeSessionCancelInviteInput, decodeSessionDeclineInviteInput, decodeSessionInviteInput, decodeSessionSetNameInput,
  decodeSessionAnswerJoinInput, decodeSessionAnswerRoleInput, decodeSessionAssignRoleInput, decodeSessionContinueWithoutInput, decodeSessionJoinInput,
  decodeSessionLiveIntent, decodeSessionLiveState, decodeSessionPerformedInput, decodeSessionRequestRoleInput, decodeSessionStartInput,
  decodeSessionStreamFrame, decoders,
} from '@lumacast/protocol';
import { parseRemoteStudioCommand, parseRemoteStudioState } from '@lumacast/stream-model';
import type { SessionRpcTarget } from '../session/service-contract';
import { defineHandlers, rpcContext } from './rpc';

export type { SessionRpcTarget } from '../session/service-contract';

export function createSessionHandlers(target: SessionRpcTarget | null) {
  const session = (): SessionRpcTarget => {
    if (!target) throw new Error('Sessions are not available.');
    return target;
  };
  return defineHandlers({
    sessionGetState: () => {
      target?.replay();
      return target?.getState() ?? SESSION_OFF;
    },
    sessionDiscover: () => session().discover(),
    sessionSetName: (_event, input) => session().setName(decodeSessionSetNameInput(input, rpcContext('sessionSetName'))),
    sessionStart: (_event, input) => session().start(decodeSessionStartInput(input, rpcContext('sessionStart'))),
    sessionJoin: (_event, input) => session().join(decodeSessionJoinInput(input, rpcContext('sessionJoin'))),
    sessionLeave: () => session().leave(),
    sessionContinueWithout: (_event, input) => session().continueWithout(decodeSessionContinueWithoutInput(input, rpcContext('sessionContinueWithout'))),
    sessionInvite: (_event, input) => session().invite(decodeSessionInviteInput(input, rpcContext('sessionInvite'))),
    sessionCancelInvite: (_event, input) => session().cancelInvite(decodeSessionCancelInviteInput(input, rpcContext('sessionCancelInvite'))),
    sessionDeclineInvite: (_event, input) => session().declineInvite(decodeSessionDeclineInviteInput(input, rpcContext('sessionDeclineInvite'))),
    sessionAnswerJoin: (_event, input) => session().answerJoin(decodeSessionAnswerJoinInput(input, rpcContext('sessionAnswerJoin'))),
    sessionAssignRole: (_event, input) => session().assignRole(decodeSessionAssignRoleInput(input, rpcContext('sessionAssignRole'))),
    sessionRequestRole: (_event, input) => session().requestRole(decodeSessionRequestRoleInput(input, rpcContext('sessionRequestRole'))),
    sessionAnswerRole: (_event, input) => session().answerRole(decodeSessionAnswerRoleInput(input, rpcContext('sessionAnswerRole'))),
    sessionSaveCopy: () => session().saveCopy(),
    sessionDiscardCopy: () => session().discardCopy(),
    sessionSendLive: (_event, intent) => session().sendLive(decodeSessionLiveIntent(intent, rpcContext('sessionSendLive'))),
    sessionSendStream: (_event, value) => {
      const command = parseRemoteStudioCommand(value);
      if (!command) throw new Error('That is not a Stream action.');
      return session().sendStream(command);
    },
    sessionPerformed: (_event, input) => session().performed(decodeSessionPerformedInput(input, rpcContext('sessionPerformed'))),
    sessionPublishLive: (_event, state) => session().publishLive(decodeSessionLiveState(state, rpcContext('sessionPublishLive'))),
    sessionPublishStream: (_event, value) => {
      const state = value === null ? null : parseRemoteStudioState(value);
      if (value !== null && !state) throw new Error('That is not the state of a Stream studio.');
      session().publishStream(state);
    },
    sessionPublishStreamFrame: (_event, frame) => (
      session().publishStreamFrame(decodeSessionStreamFrame(frame, rpcContext('sessionPublishStreamFrame')))
    ),
    sessionWatchStream: (_event, watching) => session().watchStream(decoders.boolean(watching, rpcContext('sessionWatchStream'))),
  });
}
