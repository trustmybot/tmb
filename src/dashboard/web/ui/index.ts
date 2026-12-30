// The entry point to the page's building blocks, which know nothing of tmb. Other web folders import this folder only through this file.
export { APP_NAME, AppHeader } from './AppHeader.tsx';
export { Backdrop } from './Backdrop.tsx';
export { BladeCursor } from './BladeCursor.tsx';
export { Blankslate } from './Blankslate.tsx';
export { Box, BoxHeader, BoxRow } from './Box.tsx';
export { Button, buttonClass } from './Button.tsx';
export { CardColumns, CardPlace, type CardSide, cardSides, cardTops, scrollToStacked } from './CardColumns.tsx';
export { type Choice, ChoiceMenu } from './ChoiceMenu.tsx';
export { CodeBlock } from './CodeBlock.tsx';
export { CopyButton } from './CopyButton.tsx';
export { CounterLabel } from './CounterLabel.tsx';
export { COUNT_UP_MS, countAt, CountUp } from './CountUp.tsx';
export { Elapsed, elapsedParts, elapsedSeconds, elapsedText, elapsedWords, useMinute } from './Elapsed.tsx';
export { addDays, addMonths, browserTzOffset, clockHour, dayWords, daysIn, type DaySpan, firstOfMonth, lastOfMonth, localToday, monthOf, quarterNumber, quarterSpan, spanWords, timeRangeWords, weekStart } from './days.ts';
export { DescriptionList } from './DescriptionList.tsx';
export { Disclosure } from './Disclosure.tsx';
export { ExpandingSearch, searchButtonName } from './ExpandingSearch.tsx';
export { firstLine } from './firstLine.ts';
export { Flash } from './Flash.tsx';
export { DOCK_EDGE_STRIP_PX, DOCK_LEAVE_DELAY_MS, DOCK_SLIDE_MS, HidingDock } from './HidingDock.tsx';
export { Label, LABEL_COLORS, type LabelVariant } from './Label.tsx';
export { clockText, LIVE_CONTROL_NAME, LiveControl, type LiveDetail } from './LiveControl.tsx';
export { Markdown } from './Markdown.tsx';
export { MenuArrow } from './MenuArrow.tsx';
export { MenuMark, type MenuMarkProps } from './MenuMark.tsx';
export { useModalFocus } from './modalFocus.ts';
export { MoreCues, useOverflow } from './MoreCue.tsx';
export { type NavTab, PageDock, PageNav, PageTabBar, type TabHref, useRem } from './PageNav.tsx';
export { isOnPage, ProductTour, type TourStep } from './ProductTour.tsx';
export { ProgressBar } from './ProgressBar.tsx';
export { popoverLeft } from './popoverAlign.ts';
export { usePopoverPlace } from './usePopoverPlace.ts';
export { BETWEEN_WORDS, opensWheel, type Wheel, WheelMenu, type WheelMenuTrigger, type WheelOption, WheelsMenu } from './WheelMenu.tsx';
export { RangeCalendar, type RangeCalendarProps } from './RangeCalendar.tsx';
export { periodColour, type PresetRange, type ListedPresetGroup, type PickedPeriod } from './rangePicking.ts';
export { ARIA_SORT, SortIcon } from './SortIcon.tsx';
export { CHIP_RADIUS } from './charts/series.ts';
export { relativeText, RelativeTime, saidTime } from './RelativeTime.tsx';
export { ALL_REPOS, RepoMenu } from './RepoMenu.tsx';
export { currentSection, drawnInPart, scrollspyStops, scrollProgress, scrolls, SCROLLSPY_SHOWN, ScrollspyNav, stopRows, useSectionAnchors } from './ScrollspyNav.tsx';
export { ChoiceGroup, ChoicesGroup, type MenuSetting, SettingsMenu, type SettingsTrigger, useThemeMenuOpen } from './SettingsMenu.tsx';
export { SideDock, SideNav, SideTabRow } from './SideNav.tsx';
export { SlidingNumber } from './SlidingNumber.tsx';
export { DEFAULT_HOVER_HIGHLIGHT_TONE, HOVER_HIGHLIGHT_HOST, HOVER_HIGHLIGHT_ROW, HOVER_HIGHLIGHT_TONE, HoverHighlight, highlightItem, highlightTone, STATUS_TONE } from './HoverHighlight.tsx';
export { TextShimmerWave } from './TextShimmerWave.tsx';
export { BACKGROUND_CHOICES, COLOR_MODE_CHOICES, DOCKS_CHOICES, FONT_CHOICES, IDENTITY_CHOICES, ThemeMenu, type ThemeSetting } from './ThemeMenu.tsx';
export { TmbMark } from './TmbMark.tsx';
export { BarList, changeWords, type BarListItem, type BarListProps } from './charts/BarList.tsx';
export { BoxPlot, type BoxPlotProps, type BoxPlotRow, logTicks } from './charts/BoxPlot.tsx';
export { CalendarHeatmap, type CalendarHeatmapProps, type CalendarHeatmapDay } from './charts/CalendarHeatmap.tsx';
export { ChartCard, type ChartCardProps, ChartTableView, type ChartView } from './charts/ChartCard.tsx';
export { ColumnChart, type ColumnCategory, type ColumnChartProps } from './charts/ColumnChart.tsx';
export { type ColumnPanel, ColumnPanels } from './charts/ColumnPanels.tsx';
export { type Cell, type ChartLink, type ChartTable, csvCell, csvFileName, downloadCsv, linkWords, toCsv } from './charts/csv.ts';
export { Heatmap, type HeatmapAxisItem, type HeatmapCell, type HeatmapProps } from './charts/Heatmap.tsx';
export { Histogram, type HistogramBucket, type HistogramProps, placeMarkers } from './charts/Histogram.tsx';
export { KpiTile, type KpiTileProps } from './charts/KpiTile.tsx';
export { ColourMark, Legend, type LegendEntry } from './charts/parts.tsx';
export { LineChart, type LineChartProps, type LinePoint, shortNames } from './charts/LineChart.tsx';
export { RateTile, type RateTileProps, rateWords } from './charts/RateTile.tsx';
export {
  BAR_GROW_MS,
  BAR_STAGGER_MS,
  CHART_TONES,
  type ChartTone,
  groupSeriesIntoOther,
  groupValuesIntoOther,
  type LoneSeries,
  MAX_LEGEND_ENTRIES,
  MAX_NAMED_SERIES,
  type OrdinarySeries,
  OTHER_COLOUR,
  OTHER_KEY,
  type OtherSeries,
  type Series,
  SERIES_PATTERNS,
  type SeriesPattern,
  type SeriesValue,
  seriesLook,
  type StatusIcon,
  type StatusSeries,
  TOOLTIP_OFFSET,
} from './charts/series.ts';
export { type ScatterGroup, ScatterPlot, type ScatterPlotProps, type ScatterPoint } from './charts/ScatterPlot.tsx';
export { Sparkline, type SparklineProps, type SparkPoint } from './charts/Sparkline.tsx';
export { squarify } from './charts/squarify.ts';
export { StackedBar, type StackedBarProps, type StackedSegment } from './charts/StackedBar.tsx';
export { tileLines, Treemap, type TreemapProps, type TreemapTile } from './charts/Treemap.tsx';
export { DRAWN_FIRST, DRAWN_WHOLE, drawnSpans, isPassing, REACH, type Span, spanWithin, useRowWatch, wholeBlocks } from './rowsNear.ts';
export { SWALLOWED_CLICK, useLeaving, useOpened } from './useLeaving.ts';
export { DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS, TICK_MS } from './time.ts';
