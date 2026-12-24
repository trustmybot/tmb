// The dashboard's Theme settings: each one's allowed values and default, defined once for the
// engine, which checks and stores them as the `dashboard` setting, and for the dashboard's page.
// It imports nothing, because the page is the browser's code and may not load the engine.

export const THEME_SETTINGS = {
  color_mode: { values: ["auto", "light", "dark"], fallback: "auto" },
  background: { values: ["static", "rain", "aurora", "stars"], fallback: "static" },
  font: { values: ["jetbrains-mono", "geist", "system"], fallback: "jetbrains-mono" },
  /** Whether the floating docks hide while not in use, or stay shown. */
  docks: { values: ["hide", "shown"], fallback: "shown" },
  /** Whether the header shows the project's remote account and the machine's name. */
  identity: { values: ["shown", "hidden"], fallback: "shown" },
} as const;

export type ThemeSettingName = keyof typeof THEME_SETTINGS;
export type ThemeValues = { [N in ThemeSettingName]: (typeof THEME_SETTINGS)[N]["values"][number] };

export const THEME_SETTING_NAMES = Object.keys(THEME_SETTINGS) as readonly ThemeSettingName[];
