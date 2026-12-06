// The whole background script. It holds no state, has no auth role and receives no messages: its only
// job is to make the toolbar button open the side panel. Listeners are registered synchronously at
// the top level, as extension service workers require.
import { openPanelOnActionClick, restrictSessionStorage } from '../lib/chrome';

function configure(): void {
  // An upsert that Chrome persists; repeated on install and browser start so it can never be lost.
  openPanelOnActionClick().catch(() => console.warn('side panel behaviour could not be set'));
  restrictSessionStorage().catch(() => console.warn('session storage access level could not be set'));
}

chrome.runtime.onInstalled.addListener(configure);
chrome.runtime.onStartup.addListener(configure);
configure();
