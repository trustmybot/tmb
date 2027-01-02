# Create, take or link an issue

Before filing, read the repo's effective `required` via `settings_get`. Fill them from the repo's available labels, types, fields and milestones, and ask before creating a label or milestone. Apply the Planner's remote privacy and attribution rules.

Use `issue_form_list` to find a fitting form. Follow the [title guide](titles.md) and leave unknown fields for triage. Pass the form and its answers by field ID, or a body if none fits, with the required metadata to `issue_create`. If the result contains `posting`, tmb handles GitHub creation. Resolve any `lacks`. GitHub tools can update remote issues and tmb sync records the updates.

tmb moves issue status with workflow. Set only a status tmb cannot infer, such as `todo` or `not_planned`. For an unassigned issue you file or take, use the user's nominee or the first effective `account`. If unset, ask once and record the answer. Leave existing assignments and review requests to the user. Use `issue_update` locally and the remote for synced issues.

Link a larger goal as `parent` and dependencies as `blocked_by`, with the stage (implementation, validation or integration) when known.
