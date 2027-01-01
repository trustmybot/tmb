// The work of the change: each task with its state, its pull requests, whether it is merged and who worked on it.
import type { TraceDetail, TracedAgent, TracedTask } from '../../api/index.ts';
import { agentAuthor, AuthorLine, capitalized, EntryRow, exactCount, Facts, hostWords, MarkerTile, NOT_IN_PULL_REQUEST, runModelText } from '../../shared/index.ts';
import { Muted, Section } from '../tasks/index.ts';
import { LongList, Part } from './LongList.tsx';
import { ICON, OnIssue, PullRequests, RecordLine } from './records.tsx';

const Agent = ({ agent: { role, host, maker, model, requested_model, ran_another_model, runs, of_branch: ofBranch } }: { agent: TracedAgent }) => (
  <li>
    <Facts facts={[<AuthorLine author={agentAuthor({ role, host, session: null, ranOn: { maker, billed_as: 'not_recorded', api: null }, words: capitalized(role) })} />, hostWords(host), runModelText({ model, requested_model, ran_another_model }) ?? 'model not recorded', `${exactCount(runs)} ${runs === 1 ? 'run' : 'runs'}`, ofBranch ? 'of the branch, for no single task' : null]} />
  </li>
);

const Conversation = ({ conversation: { role, ran_as: ranAs, session } }: { conversation: TracedTask['conversations'][number] }) => (
  <li>
    <Facts facts={[<AuthorLine author={agentAuthor({ role, host: ranAs[0]!.host, session, ranOn: null, words: capitalized(role) })} />, ...ranAs.map((ran) => `${capitalized(ran.role)} on ${hostWords(ran.host)}`)]} />
  </li>
);

function WhoWorked({ task: { agents, conversations } }: { task: TracedTask }) {
  if (agents.length + conversations.length === 0) return <p className="text-xs text-fg-muted">No agent or session is recorded.</p>;
  return (
    <ul aria-label="Who worked on it" className="space-y-1 text-xs text-fg-muted">
      {conversations.map((conversation) => <Conversation key={conversation.id} conversation={conversation} />)}
      {agents.map((agent, i) => <Agent key={i} agent={agent} />)}
    </ul>
  );
}

export function Work({ tasks, others }: { tasks: readonly TracedTask[]; others: TraceDetail['other_pull_requests'] }) {
  const merged = tasks.filter((task) => task.merged).length;
  return (
    <Section title="Work" total={tasks.length === 0 ? null : `${exactCount(merged)} of ${exactCount(tasks.length)} merged`}>
      <div className="space-y-5">
        {tasks.length === 0 ? (
          <Muted>No task is recorded for this change.</Muted>
        ) : (
          <LongList
            name="Work"
            items={tasks}
            rowOf={(task, isFollowed) => (
              <EntryRow
                key={task.task.id}
                data-traced-task={task.task.id}
                rail={isFollowed}
                marker={<MarkerTile icon={ICON.task} />}
                summary={<RecordLine record={task.task} />}
                below={
                  <>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                      <span className="font-semibold">{task.merged ? 'Merged' : 'Not merged'}</span>
                      {task.pull_requests.length === 0 ? <span>{NOT_IN_PULL_REQUEST}</span> : <PullRequests pullRequests={task.pull_requests} />}
                      <OnIssue record={task.task} />
                    </p>
                    <WhoWorked task={task} />
                  </>
                }
              />
            )}
          />
        )}
        {others.length > 0 ? (
          <Part title="Pull Requests With No Task">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <PullRequests pullRequests={others} />
            </p>
          </Part>
        ) : null}
      </div>
    </Section>
  );
}
