// Night's starry night: Van Gogh's painting as a still image, with its sky moving on a canvas above
// it. The image alone shows when stillness is asked for and when WebGL is missing.
import { useCallback, useState } from 'react';
import { starryNight } from '../assets/index.ts';
import { PAINTING_ANCHOR } from './painting.ts';
import { SkyCanvas } from './SkyCanvas.tsx';

export function StarryNight({ still }: { still: boolean }) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [noWebGl, setNoWebGl] = useState(false);
  const fail = useCallback(() => setNoWebGl(true), []);
  return (
    <div className="tmb-painting">
      <img src={starryNight} alt="" style={{ objectPosition: `${PAINTING_ANCHOR.x * 100}% ${PAINTING_ANCHOR.y * 100}%` }} onLoad={(e) => setImage(e.currentTarget)} />
      {image && !still && !noWebGl && <SkyCanvas scene="painting" image={image} still={false} onFail={fail} />}
    </div>
  );
}
