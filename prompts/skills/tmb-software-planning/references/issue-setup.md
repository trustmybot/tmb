# Create, take or link an issue

For filing, use `issue_form_list` and `issue_create` with the fitting form's field IDs, or a body if no form fits. Follow the [title guide](titles.md). Leave unknown fields for triage. If the result contains `posting`, tmb handles GitHub creation.

Read the repo's effective `required` via `settings_get` and use its labels, types, fields and milestones to fill requirements and any `lacks`. Ask before creating a label or milestone. Apply the Planner's remote privacy and attribution rules. GitHub tools can update remote issues and tmb sync records the updates.

tmb moves issue status with workflow. Set only a status tmb cannot infer, such as `todo` or `not_planned`. For an unassigned issue you file or take, use the user's nominee or the first effective `account`. If unset, ask once and record the answer. Leave existing assignments and review requests to the user. Use `issue_update` locally and the remote for synced issues.

Use issue links for goals and dependencies. Record a larger goal as `parent` and dependencies as `blocked_by`, with the stage (implementation, validation or integration) when known.
