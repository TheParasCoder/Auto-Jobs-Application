// Writes to stdout for ever.
const chunk = 'x'.repeat(64 * 1024);
function pump() {
  while (process.stdout.write(chunk)) {
    // keep writing until the pipe pushes back
  }
  process.stdout.once('drain', pump);
}
pump();
