// @jaa/api as a library: the application factory (tests, e2e, the local lite stack) and the route
// helpers the slice files use.
export { buildApp } from './app';
export type { BuildAppOptions } from './app';
export { registerDownload, registerRoute, registerUpload } from './http/route';
export type {
  DownloadHandler,
  DownloadResult,
  JsonDownloadResult,
  RouteHandler,
  RouteHandlerInput,
  RouteResult,
  UploadedFile,
  UploadHandler,
  UploadHandlerInput,
} from './http/route';
export { createRateLimiter } from './http/rate-limit';
export type { RateLimitDecision, RateLimiter } from './http/rate-limit';
export type { RateLimitClass, RouteSecurity, SessionAuth } from './http/types';
export { CLI_COMMANDS } from './cli/commands';
export { runCli } from './cli/run';
export type { CliCommand, CliIo } from './cli/types';
