// Icons from Lucide (lucide.dev, ISC licence) for tmb's built-in agent roles and from Tabler for the Human, all the Human's picks.
import type { ComponentType, SVGProps } from 'react';
import { CodeXml, Cpu, SearchCode } from 'lucide-react';
import { UserHexagonIcon } from './UserHexagonIcon.tsx';

type RoleIcon = ComponentType<SVGProps<SVGSVGElement> & { size?: number }>;

export const ROLE_ICONS: Readonly<Record<string, RoleIcon>> = {
  planner: Cpu,
  worker: CodeXml,
  reviewer: SearchCode,
  human: UserHexagonIcon,
};

export const roleIcon = (name: string): RoleIcon | undefined => (Object.hasOwn(ROLE_ICONS, name.toLowerCase()) ? ROLE_ICONS[name.toLowerCase()] : undefined);
