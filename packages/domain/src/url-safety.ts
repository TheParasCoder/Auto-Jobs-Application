// `@jaa/domain/url-safety`: the URL rules for a browser bundle. Importing this entry instead of
// `@jaa/domain` keeps the loopback literals (url/loopback.ts) and the provider ids of the policy
// module out of the bundle, so the production extension artifact passes its string scan while
// using the same check as the server. Nothing here may import `./url/assess`, `./url/loopback` or
// `./policy`; url-safety.test.ts enforces it.
/* eslint-disable no-restricted-imports -- the `url` folder is ours; the rule pattern for the Node built-in `url` also matches this path segment */
export type {
  AssessPublicUrlOptions,
  UrlAssessment,
  UrlAssessmentOk,
  UrlAssessmentRejected,
  UrlRejectReason,
} from './url/assess-core';
export {
  assessPublicUrl,
  describeUrlRejection,
  isSafePublicUrl,
  MAX_SAFE_URL_LENGTH,
  URL_REJECT_REASONS,
} from './url/assess-core';
export { canonicalizeUrl, hostOf, isTrackingParameter, sameHost, TRACKING_PARAMETERS } from './url/canonical';
/* eslint-enable no-restricted-imports */
