// The header's Theme button: a settings menu of the page's background, font, Day/Night and docks choice,
// each saved to the project, with a save or a read of them that failed said in words.
import {
  DeviceDesktopIcon,
  EyeClosedIcon,
  EyeIcon,
  FileBinaryIcon,
  ImageIcon,
  MoonIcon,
  PaintbrushIcon,
  SidebarCollapseIcon,
  SparkleFillIcon,
  SquareIcon,
  StarIcon,
  SunIcon,
  TypographyIcon,
} from '@primer/octicons-react';
import { BACKGROUND, type Background, chooseTheme, COLOR_MODE, type ColorMode, DOCKS, type Docks, FONT, type Font, revealColorMode, type ThemeFailure, useNight, useThemeFailure } from '../theme/index.ts';
import { ChoiceGroup, type MenuSetting, type SettingChoice, SettingsMenu } from './SettingsMenu.tsx';

export type ThemeSetting = 'background' | 'font' | 'colorMode' | 'docks';

export const BACKGROUND_CHOICES: readonly SettingChoice<Background>[] = [
  { value: 'static', label: 'Static', icon: SquareIcon },
  { value: 'rain', label: 'Digital rain', icon: FileBinaryIcon },
  { value: 'aurora', label: 'Aurora', icon: SparkleFillIcon },
  { value: 'stars', label: 'Starry night', icon: StarIcon },
];
export const FONT_CHOICES: readonly SettingChoice<Font>[] = [
  { value: 'jetbrains-mono', label: 'JetBrains Mono', fontFamily: '"JetBrains Mono Variable", monospace' },
  { value: 'geist', label: 'Geist', fontFamily: '"Geist Variable", sans-serif' },
  { value: 'system', label: 'System', fontFamily: 'var(--fontStack-sansSerif)' },
];
export const COLOR_MODE_CHOICES: readonly SettingChoice<ColorMode>[] = [
  { value: 'light', label: 'Day', icon: SunIcon },
  { value: 'dark', label: 'Night', icon: MoonIcon },
  { value: 'auto', label: 'System', icon: DeviceDesktopIcon },
];
export const DOCKS_CHOICES: readonly SettingChoice<Docks>[] = [
  { value: 'hide', label: 'Hide by themselves', icon: EyeClosedIcon },
  { value: 'shown', label: 'Always shown', icon: EyeIcon },
];

const SAVED_AS = { background: 'Background', font: 'Font', color_mode: 'Day/Night', docks: 'Docks' } as const;

const problemOf = (failure: ThemeFailure) =>
  failure.kind === 'save'
    ? `${SAVED_AS[failure.name]} was not saved: ${failure.reason}. The page is back to the project's value.`
    : `The project's Theme settings could not be read: ${failure.reason}. The page shows the values it last had.`;

const centre = (el: Element) => {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};

export function ThemeMenu() {
  const background = BACKGROUND.use();
  const font = FONT.use();
  const docks = DOCKS.use();
  const mode = COLOR_MODE.use();
  const failure = useThemeFailure();
  const night = useNight();
  const label = (choices: readonly SettingChoice<string>[], value: string) => choices.find((c) => c.value === value)?.label ?? value;
  const rows: (MenuSetting & { key: ThemeSetting })[] = [
    {
      key: 'background',
      label: 'Background',
      icon: ImageIcon,
      current: label(BACKGROUND_CHOICES, background),
      choices: <ChoiceGroup label="Background" choices={BACKGROUND_CHOICES} value={background} onPick={(v) => chooseTheme('background', v)} />,
    },
    {
      key: 'font',
      label: 'Font',
      icon: TypographyIcon,
      current: label(FONT_CHOICES, font),
      choices: <ChoiceGroup label="Font" choices={FONT_CHOICES} value={font} onPick={(v) => chooseTheme('font', v)} />,
    },
    {
      key: 'colorMode',
      label: 'Day/Night',
      icon: night ? MoonIcon : SunIcon,
      current: mode === 'auto' ? `System (${night ? 'night' : 'day'})` : label(COLOR_MODE_CHOICES, mode),
      choices: (
        <ChoiceGroup
          label="Day/Night"
          choices={COLOR_MODE_CHOICES}
          value={mode}
          onPick={(v, e) => (v === mode ? undefined : revealColorMode(v, centre(e.currentTarget)))}
        />
      ),
    },
    {
      key: 'docks',
      label: 'Docks',
      icon: SidebarCollapseIcon,
      current: label(DOCKS_CHOICES, docks),
      choices: <ChoiceGroup label="Docks" choices={DOCKS_CHOICES} value={docks} onPick={(v) => chooseTheme('docks', v)} />,
    },
  ];

  return <SettingsMenu name="Theme" icon={PaintbrushIcon} rows={rows} problem={failure && problemOf(failure)} />;
}
