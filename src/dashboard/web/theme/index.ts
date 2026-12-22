// The entry point to the page's theme: the colour mode, the background, the font and the docks, and how each is saved to the project. Other web folders import this folder only through this file.
export { COLOR_MODE, type ColorMode, isNight, subscribeNight, useNight } from './colorMode.ts';
export { BACKGROUND, type Background, createSetting, DOCKS, type Docks, FONT, type Font, type Setting } from './settings.ts';
export { revealColorMode, REVEAL_MS } from './reveal.ts';
export { chooseTheme, connectTheme, restoreTheme, type ThemeProject, type ThemeSaveFailure, useThemeSaveFailure } from './project.ts';
export { RAIN_PALETTE } from './palette.ts';
