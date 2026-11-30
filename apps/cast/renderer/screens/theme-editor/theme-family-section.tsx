import { Plus } from '@phosphor-icons/react';
import type { ThemeOwnerType } from '@lumacast/composition';
import { Button, EmptyState, Label } from '@lumacast/ui';
import { useThemeEditorScreen } from './screen-context';
import { ThemeFamilyList } from './theme-family-list';

type VisibleThemeOwnerType = Exclude<ThemeOwnerType, 'overlay'>;

export function ThemeFamilySection({ themeType }: { themeType: VisibleThemeOwnerType }) {
  switch (themeType) {
    case 'presentation':
      return <ThemeFamily themeType="presentation" heading="Presentations" createLabel="presentation" />;
    case 'lyric':
      return <ThemeFamily themeType="lyric" heading="Lyrics" createLabel="lyric" />;
  }

  return assertNever(themeType);
}

function ThemeFamily({ themeType, heading, createLabel }: {
  themeType: VisibleThemeOwnerType;
  heading: string;
  createLabel: string;
}) {
  const { state, actions } = useThemeEditorScreen();
  const themes = state.themesByType[themeType];

  return (
    <div className="flex flex-col gap-1.5">
      <Label.xs className="px-1 text-tertiary">{heading}</Label.xs>
      {themes.length === 0 ? (
        <EmptyState.Root variant="dropzone">
          <EmptyState.Action>
            <Button variant="outline" onClick={() => actions.createTheme(themeType)} label={`Create ${createLabel} theme`}>
              <Plus aria-hidden />
              Create {createLabel} theme
            </Button>
          </EmptyState.Action>
        </EmptyState.Root>
      ) : (
        <ThemeFamilyList themeType={themeType} themes={themes} />
      )}
    </div>
  );
}

function assertNever(value: never): never {
  throw new Error(`Unhandled visible theme owner: ${String(value)}`);
}
