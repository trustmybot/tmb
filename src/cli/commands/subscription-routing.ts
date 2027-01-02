import { probeSubscriptionQuota, subscriptionCommand, subscriptionPlanner } from "../../adapters/index.ts";
import {
  API_BILLING, continueStartPlan, HandlerError, hostsSetUp, hostStartToRun, type HostStart, type LocalSession,
  PANEL_REVIEW, PLANNER_ROLE, readSettings, REVIEWER, type RoleContinueRequest, type RoleStartRequest,
  type Store, type SubscriptionCandidate, subscriptionRefusal, subscriptionRoute, WORKER,
} from "../../engine/index.ts";

type Request = RoleStartRequest | RoleContinueRequest;
type Billing = Parameters<typeof subscriptionRefusal>[0];

/** What pays for a start of `request` on `host`, as the settings and its own options say. */
function billingOf(store: Store, host: string, request: RoleStartRequest): Billing {
  const stored = readSettings(store).role_models?.[host]?.[request.role];
  const { server, model, billing = stored?.billing, provider = stored?.provider } = request;
  // A hosted model or the API named for this start takes the place of a stored local server.
  const replacesServer = (model ?? request.billing ?? request.provider) !== undefined;
  return { server: server ?? (replacesServer ? undefined : stored?.server), billing, provider, range: stored?.range };
}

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
      const refusedFor = (billing: Billing): SubscriptionCandidate | null => {
        const reason = subscriptionRefusal(billing);
        return reason === null ? null : { host, lastStart, quota: { reason: `the ${role}'s pair ${reason}`, isBilling: true } };
      };
      // Before the quota, since no sign-in or reset makes the policy take such a pair. A resumed conversation keeps its own.
      const neverTaken = "resume" in request ? null : refusedFor(billingOf(store, host, request));
      if (neverTaken !== null) return neverTaken;
      if ("reason" in quota) return { host, lastStart, quota };
      try {
        const start = plan(store, host);
        // The built plan has the last word: a range, or a local planner's session, settles who pays only here.
        const notOnSubscription = refusedFor({
          server: start.local?.server,
          billing: start.api || start.paidProvider ? API_BILLING : undefined,
          provider: start.api?.provider,
        });
        if (notOnSubscription !== null) return notOnSubscription;
        if (start.host !== host) throw new HandlerError("refused", `The start runs on ${start.host}, not on this host`);
        if (!quota.account || ("resume" in request && start.options.subscriptionAccount !== quota.account)) {
          throw new HandlerError("refused", "Cannot verify the original subscription. Sign back in or start a new run.");
        }
        plans.set(host, { ...start, options: { ...start.options, subscriptionAccount: quota.account } });
        return { host, lastStart, quota };
      } catch (error) {
        if (!(error instanceof HandlerError)) throw error;
        return { host, lastStart, quota: { reason: error.message } };
      }
    });
    // A recorder can publish while another host is still answering or a plan is being built.
    for (const [index, candidate] of candidates.entries()) {
      const { recheck } = readings[index]!.quota;
      if (recheck && plans.has(candidate.host)) candidate.quota = recheck();
    }
    const { host, evidence } = subscriptionRoute(candidates, policy.limits ?? {}, Date.now());
    const chosen = plans.get(host)!;
    const warning = [chosen.warning, `Subscription selected ${host}. ${evidence}`].filter(Boolean).join("\n");
    return { ...chosen, argv: subscriptionCommand(host, chosen.argv), warning };
  });
}
