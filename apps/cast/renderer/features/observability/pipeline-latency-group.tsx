import type { NdiPipelineStageStats, NdiSenderPerformanceDiagnostics } from '@lumacast/protocol';
import { Figure, FigureRow, FigureTable } from './figure-table';

type Pipeline = NdiSenderPerformanceDiagnostics['pipeline'];

/** The way of a frame from a change on screen to the return of the native send call, with the p95 that is too slow. */
const STEPS: ReadonlyArray<[label: string, pick: (pipeline: Pipeline) => NdiPipelineStageStats, warnP95: number]> = [
  ['Take to sent', (p) => p.takeToNativeSend, 66],
  ['Take of the next slide to sent', (p) => p.takeReasonToNativeSend.sequential, 66],
  ['Take of another slide to sent', (p) => p.takeReasonToNativeSend.jump, 66],
  ['Take in another item to sent', (p) => p.takeReasonToNativeSend.crossItem, 66],
  ['Slide activated to sent', (p) => p.activateToNativeSend, 66],
  ['Change on screen to sent', (p) => p.signatureToNativeSend, 66],
  ['Frame age when sent', (p) => p.frameAgeAtNativeSend, 50],
  ['Capture to window send', (p) => p.captureToRendererSend, 20],
  ['Window to main process', (p) => p.rendererToMainIpc, 10],
  ['In the main process', (p) => p.mainHandler, 5],
  ['Main process to NDI host', (p) => p.mainToHostIpc, 10],
  ['Worker to NDI host', (p) => p.directWorkerToHostIpc, 10],
  ['In the NDI host', (p) => p.hostToNative, 20],
];

export function PipelineLatencyGroup({ pipeline }: { pipeline: Pipeline }) {
  return (
    <FigureTable label="Delay" columns={['Delay (ms)', 'Median', 'p95', 'Last']}>
      {STEPS.map(([label, pick, warnP95]) => {
        const stats = pick(pipeline);
        return (
          <FigureRow key={label} name={label}>
            {stats.count === 0 ? <Figure span={3} muted>Not measured</Figure> : (
              <>
                <Figure>{stats.p50.toFixed(1)}</Figure>
                <Figure highlight={stats.p95 > warnP95}>{stats.p95.toFixed(1)}</Figure>
                <Figure>{stats.lastMs.toFixed(1)}</Figure>
              </>
            )}
          </FigureRow>
        );
      })}
    </FigureTable>
  );
}
