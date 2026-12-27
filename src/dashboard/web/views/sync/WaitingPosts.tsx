import type { QueuedPost } from '../../api/index.ts';
import { Badge, capitalized, ENTITY_LINK, hrefFor } from '../../shared/index.ts';
import { Box, BoxHeader, BoxRow, RelativeTime } from '../../ui/index.ts';
import { POST_WORD, reasonsOf } from './choice.ts';

/** The look each state of a post borrows from the status map. */
const STATE_LOOK: Readonly<Record<QueuedPost['state'], string>> = { refused: 'refused', waiting: 'pending', sending: 'in_progress' };

export function WaitingPosts({ posts }: { posts: readonly QueuedPost[] }) {
  const reasons = reasonsOf(posts);
  return (
    <Box>
      <BoxHeader>
        <h3 className="text-base font-semibold text-fg">Waiting to be posted</h3>
      </BoxHeader>
      {posts.length === 0 && (
        <BoxRow>
          <p className="text-sm text-fg-muted">Nothing is waiting.</p>
        </BoxRow>
      )}
      {posts.map((post, at) => (
        <BoxRow key={at} className="space-y-1 text-sm" data-queued-post={post.state}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge value={STATE_LOOK[post.state]}>{post.state}</Badge>
            <span className="text-fg-muted">
              {capitalized(POST_WORD[post.kind])}, queued <RelativeTime value={post.asked_at} />
            </span>
          </div>
          <a href={hrefFor('issue', post.issue_id)} className={`${ENTITY_LINK} block font-medium wrap-anywhere`}>
            {post.issue_title}
          </a>
          <p className="text-xs text-fg-muted wrap-anywhere">{reasons[at]}</p>
        </BoxRow>
      ))}
    </Box>
  );
}
