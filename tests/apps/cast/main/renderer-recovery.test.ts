import { createRendererRecovery, decideRendererRecovery, isRendererCrashReason } from '../../../../apps/cast/main/renderer-recovery';
import { testRendererRecoveryContract } from '../../../support/renderer-recovery-contract';

testRendererRecoveryContract({
  decideRendererRecovery,
  isRendererCrashReason,
  createRendererRecovery: ({ beforeRecovery, ...deps }, options) => createRendererRecovery({
    ...deps,
    blackoutNdi: beforeRecovery,
  }, options),
});
