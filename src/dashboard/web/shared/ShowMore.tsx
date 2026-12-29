import { Button } from '../ui/index.ts';

/** The button under a list or a table cut short, which shows its next rows. */
export const ShowMore = ({ onMore, isLoading = false }: { onMore: () => void; isLoading?: boolean }) => (
  <div className="flex justify-center">
    <Button data-show-more="" onClick={onMore} disabled={isLoading}>
      Show more
    </Button>
  </div>
);
