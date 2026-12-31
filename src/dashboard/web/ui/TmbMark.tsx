// tmb's logo mark, the day or the night drawing by the colour mode; `bladesOnly` leaves out the square behind it. Decorative: its name stands in words beside it.
import { bladesDay, bladesNight, markDay, markNight } from '../assets/index.ts';

export function TmbMark({ size, bladesOnly = false, className = '' }: { size: number; bladesOnly?: boolean; className?: string }) {
  return (
    <>
      <img src={bladesOnly ? bladesDay : markDay} alt="" width={size} height={size} className={`${className} dark:hidden`} />
      <img src={bladesOnly ? bladesNight : markNight} alt="" width={size} height={size} className={`${className} hidden dark:block`} />
    </>
  );
}
