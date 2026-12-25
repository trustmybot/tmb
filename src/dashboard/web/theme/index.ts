// The entry point to the page's theme: the colour mode, the background, the font, the docks and whether the header names the account and machine, and how each is saved to the project. Other web folders import this folder only through this file.
export { COLOR_MODE, type ColorMode, isNight, subscribeNight, useNight } from './colorMode.ts';
export { BACKGROUND, type Background, createSetting, DOCKS, type Docks, FONT, type Font, IDENTITY, type IdentityShown, type Setting } from './settings.ts';
export { revealColorMode, REVEAL_MS } from './reveal.ts';
export { chooseTheme, connectTheme, restoreTheme, type ThemeProject, type ThemeFailure, useThemeFailure } from './project.ts';
export { RAIN_PALETTE } from './palette.ts';
