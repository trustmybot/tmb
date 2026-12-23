// tmb's logo mark, the day or the night drawing by the colour mode. Decorative: its name stands in words beside it.
import { markDay, markNight } from '../assets/index.ts';

export function TmbMark({ size, className = '' }: { size: number; className?: string }) {
  return (
    <>
      <img src={markDay} alt="" width={size} height={size} className={`${className} dark:hidden`} />
      <img src={markNight} alt="" width={size} height={size} className={`${className} hidden dark:block`} />
    </>
  );
}
