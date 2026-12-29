/** Public API for the status feature. */
export { useRuntimeStats } from './use-runtime-stats';
export { countMissedFrames, getProgramCaptureMisses } from '../../output/program-video-capture';
export type { CapturePurpose, ProgramCaptureMisses } from '../../output/program-video-capture';
export { computeStreamFigures } from './stream-figures';
export type { StreamFigures, StreamFiguresInput } from './stream-figures';
