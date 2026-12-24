// Whose dashboard this is: the project's remote account, as its settings name it, and the machine it runs on.
import { readSettings, type Store } from "../../engine/index.ts";
import { inEnginesWords } from "./setting-refusal.ts";

/** A host name as the page shows it: without the `.local` a Mac adds on its own network. */
export const machineName = (hostname: string): string => hostname.replace(/\.local$/i, "");

export const projectIdentity = (store: Store, machine: string) => ({ account: inEnginesWords(() => readSettings(store).account), machine });
