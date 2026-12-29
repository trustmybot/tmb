// The Tasks page over rows a test gives, with a stand-in for the server that keeps its pins. Every read of the tasks and
// every pin sent is told in `harnessReads`.
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";

type Row = Record<string, unknown>;

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const { TasksView } = await import(path.join(WEB, "views", "tasks", "TasksView.tsx"));

const client = new QueryClient();
const sent: string[] = ((globalThis as { harnessReads?: string[] }).harnessReads = []);

export function ServedTasks({ rows, pinned }: { rows: Row[]; pinned: string[] }) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const route = String(input).replace(/^.*\/api\//, "");
    if (route === "token") return Response.json({ token: "t" });
    if (route.startsWith("graph/repos")) return Response.json({ repos: [] });
    if (init?.method === "POST") {
      const { id } = JSON.parse(String(init.body)) as { id: string };
      sent.push(`${route} ${id}`);
      const others = pinned.filter((other) => other !== id);
      pinned.splice(0, pinned.length, ...(route.endsWith("/pin") ? [id] : []), ...others);
      return Response.json({});
    }
    if (route.startsWith("pins/")) return Response.json({ cap: 3, pins: pinned.map((id) => ({ kind: "task", id, repo: null, at: "", row: rows.find((row) => row.id === id) })) });
    sent.push(route);
    const delivery = new URLSearchParams(route.split("?")[1]).getAll("delivery");
    const deliveryOf = (row: Row) => (row.pull_request as { state: string } | null)?.state ?? "none";
    return Response.json(delivery.length === 0 ? rows : rows.filter((row) => delivery.includes(deliveryOf(row))));
  }) as typeof fetch;
  return createElement(QueryClientProvider, { client }, createElement(TasksView));
}
