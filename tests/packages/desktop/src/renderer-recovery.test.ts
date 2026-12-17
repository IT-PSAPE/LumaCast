import { createRendererRecovery, decideRendererRecovery, isRendererCrashReason } from '../../../../packages/desktop/src/renderer-recovery';
import { testRendererRecoveryContract } from '../../../support/renderer-recovery-contract';

testRendererRecoveryContract({ createRendererRecovery, decideRendererRecovery, isRendererCrashReason });
