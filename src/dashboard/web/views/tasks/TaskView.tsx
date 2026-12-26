import { useApi, type TaskDetail } from '../../api/index.ts';
import { Loading } from '../../shared/index.ts';
import { TaskPage } from './TaskPage.tsx';

export function TaskView({ id }: { id: string }) {
  const q = useApi<TaskDetail>(`tasks/${id}`);
  return <Loading q={q}>{(d) => <TaskPage key={id} detail={d} />}</Loading>;
}
