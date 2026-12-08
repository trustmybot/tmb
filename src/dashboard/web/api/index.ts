// The entry point to the page's API client: its reads, its writes and the shapes they return. Other web folders import this folder only through this file.
export { type Actor, type CheckCommand, type IssueDetail, type GraphStatus, query, type Row, type Summary, type TaskDetail, useApi, useGraphStatus, useIssueWrite, useLiveRefresh } from './client.ts';
