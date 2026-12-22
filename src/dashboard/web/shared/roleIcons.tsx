// Icons from Lucide (lucide.dev, ISC licence), the Human's pick for tmb's built-in roles.
import { CodeXml, Cpu, type LucideIcon, SearchCode } from 'lucide-react';

export const ROLE_ICONS: Readonly<Record<string, LucideIcon>> = {
  planner: Cpu,
  worker: CodeXml,
  reviewer: SearchCode,
};

export const roleIcon = (name: string): LucideIcon | undefined => (Object.hasOwn(ROLE_ICONS, name.toLowerCase()) ? ROLE_ICONS[name.toLowerCase()] : undefined);
