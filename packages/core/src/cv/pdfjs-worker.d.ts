// @jaa/cv is compiled as source in this package's program, and pdfjs-dist ships no declaration for
// its worker bundle. The same declaration lives in packages/cv/src/pdfjs-worker.d.ts, which only that
// package's tsconfig includes; this copy can go once the declaration travels with the cv module.
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
