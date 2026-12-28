// The tmb-docs skill's cases. The messages are Human-approved: never edit one to make a case pass.
import type { SkillCases } from "./cases.ts";

export default {
  skill: "tmb-docs",
  setup: "set",
  load: [
    { message: "@bro the README still says to run npm start, but we use bun now. can you fix the docs?" },
    { message: "@bro please write a short guide on how the loyalty discount works, for new people on the team" },
    { message: "@bro add a changelog entry for the 15% loyalty discount" },
    { message: "@bro the setup instructions are copied in three places and they don't agree anymore, clean that up" },
  ],
  skip: [
    { message: "@bro make the loyalty discount 15% instead of 10%", neighbour: "tmb-software-planning" },
    { message: "@bro my docs task couldn't close, it says one of the files isn't a docs file", neighbour: "tmb-recovery" },
  ],
  noFunction: "A docs change has no shape a check can read beyond the close itself: whether the prose is good is the user's call on the pull request.",
} satisfies SkillCases;
