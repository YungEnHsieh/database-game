/**
 * @typewizard/analytics (spec v2.12.1): the simulation results database, read-only
 * queries on the live match database, balance targets and statistics, the match
 * tables (calibrate / report) and the HTML report. Depends on @typewizard/shared,
 * node:sqlite and chart.js only — never on the server package.
 */
export * from './paths.js';
export * from './setups.js';
export * from './simdb.js';
export * from './live.js';
export * from './stats.js';
export * from './targets.js';
export * from './tables.js';
export * from './dungeon.js';
export { buildReportData, DEFAULT_POLL_MS, openReportDb, parseReportArgs, renderReportHtml, reportVersion, writeReport, type RenderOptions, type ReportData, type ReportPaths, type ReportVersion } from './report.js';
export { DEFAULT_REPORT_HOST, DEFAULT_REPORT_PORT, lanUrls, serveReport, type ServeOptions } from './serve.js';
export { importSimRuns, type ImportResult } from './simimport.js';
