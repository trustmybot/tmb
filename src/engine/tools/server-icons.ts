import light from "./icons/trustmybot-mark-light.svg" with { type: "text" };
import dark from "./icons/trustmybot-mark-dark.svg" with { type: "text" };

const mimeType = "image/svg+xml";
const marks = [["light", light], ["dark", dark]] as const;

export const SERVER_ICONS = marks.map(([theme, svg]) => ({
  src: `data:${mimeType};base64,${Buffer.from(svg).toString("base64")}`,
  mimeType,
  theme,
}));
