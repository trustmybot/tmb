import { probeSubscriptionQuota, subscriptionCommand, subscriptionPlanner } from "../../adapters/index.ts";
import {
  continueStartPlan, HandlerError, hostsSetUp, hostStartToRun, type HostStart, type LocalSession,
  PANEL_REVIEW, PLANNER_ROLE, readSettings, REVIEWER, type RoleContinueRequest, type RoleStartRequest,
  type Store, type SubscriptionCandidate, subscriptionRoute, WORKER,
} from "../../engine/index.ts";

type Request = RoleStartRequest | RoleContinueRequest;

/** Read the record synchronously on each side of the probes, so no database transaction spans host I/O. */
export async function dispatchPlan(
  record: <T>(use: (store: Store) => T) => T | null,
  projectDir: string, request: Request, local: LocalSession | undefined, parent: string | undefined,
  env: NodeJS.ProcessEnv, read = probeSubscriptionQuota,
): Promise<HostStart | null> {
  const { role } = request;
  const plan = (store: Store, host?: string) => "resume" in request
    ? continueStartPlan(store, projectDir, request)
    : hostStartToRun(store, projectDir, host ? { ...request, host } : request, local);
  const initial = record((store) => {
    const settings = readSettings(store);
    const policy = settings.quota_balancer;
    if (!policy || role === PLANNER_ROLE) return { legacy: plan(store) };
    const managed = role === WORKER || role === REVIEWER;
    const configured = hostsSetUp(settings);
    const pinned = "resume" in request ? plan(store).host : request.host;
    if (pinned !== undefined && !configured.includes(pinned)) {
      throw new HandlerError("refused", `--host: choose a configured host, got ${JSON.stringify(pinned)}`);
    }
    if ("review" in request && request.review === PANEL_REVIEW && !pinned) {
      throw new HandlerError("refused", "Use the panel command with --host from feature_brief");
    }
    let hosts = pinned ? [pinned] : configured;
    if (!managed && !pinned) {
      const host = settings.role_hosts?.[role];
      if (!host) throw new HandlerError("refused", "Specify the role's subscription with --host");
      hosts = [host];
    }
    if (managed && !policy.enabled) {
      const planners = configured.filter((host) => settings.host_roles?.[host] === PLANNER_ROLE);
      const own = (parent && store.getSession(parent)?.host) || subscriptionPlanner(env) || (planners.length === 1 ? planners[0] : undefined);
      if (!own || !planners.includes(own) || (pinned && pinned !== own)) {
        throw new HandlerError("refused", "Quota Balancer is off. Start from the planner's session on its own host or enable quota_balancer.");
      }
      hosts = [own];
    }
    return { hosts, policy };
  });
  if (!initial) return null;
  if (initial.legacy !== undefined) return initial.legacy;
  const readings = await Promise.all(initial.hosts.map(async (host) => ({ host, quota: await read(host, env) })));
  return record((store) => {
    const policy = readSettings(store).quota_balancer;
    if (!policy || JSON.stringify(policy) !== JSON.stringify(initial.policy)) {
      throw new HandlerError("refused", "Subscription policy changed during dispatch. Retry the start.");
    }
    const plans = new Map<string, HostStart>();
    const candidates = readings.map(({ host, quota }): SubscriptionCandidate => {
      const lastStart = store.latestHostRun(role, host)?.startedAt ?? "";
      if ("reason" in quota) return { host, lastStart, quota };
      try {
        const start = plan(store, host);
        if (start.api || start.local || start.paidProvider || start.host !== host) {
          throw new HandlerError("refused", "Choose a hosted subscription model without API billing or a local server");
        }
        if (!quota.account || ("resume" in request && start.options.subscriptionAccount !== quota.account)) {
          throw new HandlerError("refused", "Cannot verify the original subscription. Sign back in or start a new run.");
        }
        plans.set(host, {
          ...start,
          argv: [quota.program, ...start.argv.slice(1)],
          options: { ...start.options, subscriptionAccount: quota.account },
        });
        return { host, lastStart, quota };
      } catch (error) {
        if (!(error instanceof HandlerError)) throw error;
        return { host, lastStart, quota: { reason: error.message } };
      }
    });
    // A recorder can publish while another host is still answering or a plan is being built.
    for (const [index, candidate] of candidates.entries()) {
      const { recheck } = readings[index]!.quota;
      const start = plans.get(candidate.host);
      if (recheck && start) candidate.quota = recheck(start.argv);
    }
    const { host, evidence } = subscriptionRoute(candidates, policy.limits ?? {}, Date.now());
    const chosen = plans.get(host)!;
    const warning = [chosen.warning, `Subscription selected ${host}. ${evidence}`].filter(Boolean).join("\n");
    return { ...chosen, argv: subscriptionCommand(host, chosen.argv), warning };
  });
}
