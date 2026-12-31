// Icons from Lucide (lucide.dev, ISC licence) for a planner whose app has no logo and from Tabler for the user while git has no name for them, both the user's picks.
import type { ComponentType, SVGProps } from 'react';
import { Cpu } from 'lucide-react';
import { UserHexagonIcon } from './UserHexagonIcon.tsx';

type RoleIcon = ComponentType<SVGProps<SVGSVGElement> & { size?: number }>;

export const ROLE_ICONS: Readonly<Record<string, RoleIcon>> = {
  planner: Cpu,
  human: UserHexagonIcon,
};

export const roleIcon = (name: string): RoleIcon | undefined => (Object.hasOwn(ROLE_ICONS, name.toLowerCase()) ? ROLE_ICONS[name.toLowerCase()] : undefined);
