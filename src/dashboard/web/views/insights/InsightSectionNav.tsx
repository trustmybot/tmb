import { queryHref } from '../../shared/index.ts';
import { type NavTab, SideNav } from '../../ui/index.ts';
import { SECTION_PARAM } from './reads.ts';
import { INSIGHT_SECTIONS, type InsightSectionKey, sectionPath } from './sections.ts';

const TABS: readonly NavTab[] = INSIGHT_SECTIONS.map(({ key, title, icon }) => [key, title, icon]);
const sectionHref = (key: string) => queryHref({ [SECTION_PARAM]: null }, sectionPath(key as InsightSectionKey));

export const InsightSectionNav = ({ current }: { current: InsightSectionKey }) => <SideNav label="Insights sections" tabs={TABS} active={current} hrefOf={sectionHref} />;
