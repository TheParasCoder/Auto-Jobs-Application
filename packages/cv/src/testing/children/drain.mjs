// Stand-in parser children for the host tests. Each one misbehaves in exactly one way.

/** Reads the whole request, as the real child does, so the host never sees EPIPE instead of the fault under test. */
export async function drainStdin() {
  process.stdin.resume();
  await new Promise((resolve) => process.stdin.once('end', resolve));
}

export function respond(value) {
  process.stdout.write(JSON.stringify(value) + '\n', () => process.exit(0));
}
