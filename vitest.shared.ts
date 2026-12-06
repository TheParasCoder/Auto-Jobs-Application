/** Shared Vitest project settings. Each package has a tiny vitest.config.ts that calls one of these. */
export function nodeProject(name: string) {
  return {
    test: {
      name,
      environment: 'node' as const,
      include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
      testTimeout: 15_000,
      hookTimeout: 30_000,
    },
  };
}
