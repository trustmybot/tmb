/** Text from the project's files on one line, so a path or summary cannot forge a heading of a session's context. */
export const oneLineText = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, " ").trim();
