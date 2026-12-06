// Behaves like the real child when a parser dependency cannot be loaded: marker on stderr, exit code 71, no response.
import { writeSync } from 'node:fs';

import { drainStdin } from './drain.mjs';

await drainStdin();
writeSync(2, 'JAA_CHILD_STARTUP_FAILED ERR_MODULE_NOT_FOUND\n');
process.exit(71);
