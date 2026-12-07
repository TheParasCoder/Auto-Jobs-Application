// The Auto apply switch and background preparation: drafts are prepared a few at a time; with the
// switch on, what may be sent is sent through a run under the stored consent, the rest waits in
// guided mode.
export { dispatchAutoApply } from './dispatch';
export type { DispatchResult } from './dispatch';
export {
  afterDraftAnswer,
  applicationPrepareHandler,
  countPreparing,
  enqueuePreparations,
  prepareApplicationsBatch,
  prepareDedupeKey,
  queueSearchPreparations,
} from './prepare';
export { AUTO_APPLY_SETTINGS } from './settings';
export { getAutoApplyState, loadAutoApplySetting, switchAutoApply } from './state';
export type { AutoApplySettingRow } from './state';
