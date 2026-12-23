// The page's background, behind all content and never taking a pointer event: the chosen one of
// the logo's static teal wash, the digital rain, the aurora or the starry night, which is Van Gogh's painting by
// night and a drawn sky by day.
import { useCallback, useState } from 'react';
import { BACKGROUND, useNight } from '../theme/index.ts';
import { DigitalRain } from './DigitalRain.tsx';
import { REDUCED_MOTION_QUERY, useMediaQuery } from './PageNav.tsx';
import { SkyCanvas } from './SkyCanvas.tsx';
import { StarryNight } from './StarryNight.tsx';

export function Backdrop() {
  const chosen = BACKGROUND.use();
  const painting = useNight() && chosen === 'stars';
  const still = useMediaQuery(REDUCED_MOTION_QUERY);
  const [noWebGl, setNoWebGl] = useState(false);
  const fail = useCallback(() => setNoWebGl(true), []);
  const shown = noWebGl && !painting && (chosen === 'aurora' || chosen === 'stars') ? 'static' : chosen;
  return (
    <div className="tmb-backdrop" data-bg={shown} aria-hidden="true">
      {shown === 'rain' && <DigitalRain still={still} />}
      {painting && <StarryNight still={still} />}
      {!painting && (shown === 'aurora' || shown === 'stars') && <SkyCanvas scene={shown} still={still} onFail={fail} />}
    </div>
  );
}
