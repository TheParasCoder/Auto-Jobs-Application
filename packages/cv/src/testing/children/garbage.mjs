// Exits cleanly after writing something that is not a response.
import { drainStdin } from './drain.mjs';

await drainStdin();
process.stdout.write('pdf.js says hello\n{"ok":true,"result":', () => process.exit(0));
