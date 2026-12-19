import type { ThemeMode } from '../../types/ui';

type Box = readonly [x: number, y: number, width: number, height: number];
type ResolvedTheme = Exclude<ThemeMode, 'system'>;

const VIEW = { width: 256, height: 144 } as const;

const SURFACES: readonly Box[] = [
  [28, 4, 40, 6], [92, 4, 72, 6], [233, 4, 16, 6], [65, 130, 40, 7],
  ...[63, 82, 101].flatMap((y): Box[] => [[202, y, 22, 15], [227, y, 22, 15]]),
];
const RULES: readonly Box[] = [
  [0, 14, 256, 1], [0, 72, 58, 1], [58, 14, 1, 130], [58, 27, 138, 1], [58, 124, 138, 1], [196, 14, 1, 130], [197, 48, 59, 1],
];
const CONTROLS: readonly Box[] = [[29, 5, 13, 4], [86, 20, 18, 3], [109, 20, 14, 3], [220, 54, 12, 3]];
const HEADINGS: readonly Box[] = [[6, 20, 22, 4], [8, 32, 30, 3], [6, 78, 18, 4]];
const ROWS: readonly Box[] = [
  [8, 42, 24, 3], [8, 51, 34, 3], [8, 60, 28, 3], [8, 88, 32, 3], [8, 97, 26, 3], [8, 106, 36, 3], [8, 115, 22, 3], [8, 124, 30, 3],
];
const ACTIVE_TABS: readonly Box[] = [[65, 20, 16, 3], [202, 54, 14, 3]];
const SLIDES = [33, 63, 93].flatMap((y) => [64, 107, 150].map((x) => ({ x, y })));
const LIVE_SLIDE = 1;

/** A small drawing of the Show screen. Each half of `system` is drawn in its own theme. */
export function ThemePreview({ mode }: { mode: ThemeMode }) {
  return (
    <svg viewBox={`0 0 ${VIEW.width} ${VIEW.height}`} className="h-auto w-30 shrink-0 rounded-hairline" aria-hidden="true">
      <ShowScreen theme={mode === 'dark' ? 'dark' : 'light'} />
      {mode === 'system' ? (
        <svg x={VIEW.width / 2} width={VIEW.width / 2} height={VIEW.height} viewBox={`${VIEW.width / 2} 0 ${VIEW.width / 2} ${VIEW.height}`}>
          <ShowScreen theme="dark" />
        </svg>
      ) : null}
      <rect x={0.5} y={0.5} width={VIEW.width - 1} height={VIEW.height - 1} rx={3.5} fill="none" stroke="var(--border-color-secondary)" />
    </svg>
  );
}

function ShowScreen({ theme }: { theme: ResolvedTheme }) {
  return (
    <g data-theme={theme}>
      <rect {...VIEW} fill="var(--background-color-primary)" />
      <Boxes boxes={SURFACES} fill="var(--background-color-surface-hover)" />
      <rect x={214} y={4} width={16} height={6} rx={2} fill="var(--color-success)" fillOpacity={0.15} />
      <rect x={4} y={29} width={50} height={9} rx={2} fill="var(--background-color-surface-selected)" />
      <Boxes boxes={RULES} fill="var(--border-color-secondary)" radius={0} />
      {[6, 12, 18].map((x) => <circle key={x} cx={x + 2} cy={7} r={2} fill="var(--border-color-primary)" />)}
      <Boxes boxes={CONTROLS} fill="var(--border-color-primary)" />
      <Boxes boxes={HEADINGS} fill="var(--text-color-secondary)" />
      <Boxes boxes={ROWS} fill="var(--text-color-tertiary)" />
      <Boxes boxes={ACTIVE_TABS} fill="var(--color-brand)" />
      {SLIDES.map(({ x, y }, index) => (
        <g key={`${x}-${y}`}>
          <rect x={x + 0.5} y={y + 0.5} width={39} height={25} rx={1.5} fill="var(--background-color-surface-hover)" stroke={index === LIVE_SLIDE ? 'var(--color-brand)' : 'var(--border-color-secondary)'} />
          <Boxes boxes={[[x + 10, y + 9, 20, 2], [x + 13, y + 13, 14, 2]]} fill="var(--text-color-tertiary)" radius={1} />
        </g>
      ))}
      <rect x={168} y={130} width={22} height={7} rx={2} fill="var(--color-brand-solid)" />
      <rect x={197} y={15} width={59} height={33} fill="var(--color-black)" />
    </g>
  );
}

function Boxes({ boxes, fill, radius = 2 }: { boxes: readonly Box[]; fill: string; radius?: number }) {
  return boxes.map(([x, y, width, height]) => <rect key={`${x}-${y}`} x={x} y={y} width={width} height={height} rx={Math.min(radius, height / 2)} fill={fill} />);
}
