// Which sessions have tmb work. The one place that says it: the step to schema version 81 keeps the usage of these sessions only, and so
// does what records usage after it. It imports nothing, as that step runs it on a record of version 80: a change here that such a
// record cannot run, or that would keep other sessions, first copies this text into the step.

/** The record kinds a session's own write to is work: not its sessions, gate decisions, settings or what tmb writes about a check. */
const WORK_KINDS = ["task", "run", "issue", "issue_link", "pending_change", "comment", "decision_link", "discussion", "review", "feature", "message"];

/**
 * A condition on a row of `sessions`: it, or another session of its conversation, started a task or a run, made or changed an issue, a
 * note, a review or a feature branch, or sent, received or claimed a message. A notice to every session makes no work of those it reaches.
 */
export const HAS_TMB_WORK = `EXISTS (
  SELECT 1 FROM sessions AS worked WHERE (worked.id = sessions.id OR worked.conversation_id = sessions.conversation_id) AND (
    EXISTS (SELECT 1 FROM tasks WHERE tasks.session_id = worked.id)
    OR EXISTS (SELECT 1 FROM runs WHERE runs.session_id = worked.id)
    OR EXISTS (SELECT 1 FROM messages WHERE worked.id IN (messages.from_session, messages.to_session, messages.held_by))
    OR EXISTS (SELECT 1 FROM events WHERE events.actor_session = worked.id AND events.record_kind IN (${WORK_KINDS.map((kind) => `'${kind}'`).join(", ")}))
  )
)`;
