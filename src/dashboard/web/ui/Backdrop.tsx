// The page's background, behind all content and never taking a pointer event: the chosen one of
// the logo's static teal-to-green wash, the digital rain, the aurora or the starry night.
import { useCallback, useState } from 'react';
import { BACKGROUND } from '../theme/index.ts';
import { DigitalRain } from './DigitalRain.tsx';
import { REDUCED_MOTION_QUERY, useMediaQuery } from './PageNav.tsx';
import { SkyCanvas } from './SkyCanvas.tsx';

export function Backdrop() {
  const chosen = BACKGROUND.use();
  const still = useMediaQuery(REDUCED_MOTION_QUERY);
  const [noWebGl, setNoWebGl] = useState(false);
  const fail = useCallback(() => setNoWebGl(true), []);
  const shown = noWebGl && (chosen === 'aurora' || chosen === 'stars') ? 'static' : chosen;
  return (
    <div className="tmb-backdrop" data-bg={shown} aria-hidden="true">
      {shown === 'rain' && <DigitalRain still={still} />}
      {(shown === 'aurora' || shown === 'stars') && <SkyCanvas scene={shown} still={still} onFail={fail} />}
    </div>
  );
}
