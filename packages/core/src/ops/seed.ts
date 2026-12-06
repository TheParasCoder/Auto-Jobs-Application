import { AppError } from '@jaa/platform';

import type { AppContext } from '../context';

export interface DemoSeedResult {
  /** Demo user ids by subject. */
  users: Record<string, string>;
  /** Board ids by `<provider>/<tenant>`. */
  boards: Record<string, string>;
}

/**
 * Applies the demo seed (demo sign-in identities, fixture boards, the sample employer's fixture
 * grants, a released global kill switch). Safe to repeat. Refuses in production before anything is
 * loaded: the seed code is imported only when it is really going to run.
 */
export async function seedDemoData(ctx: AppContext): Promise<DemoSeedResult> {
  if (ctx.config.env === 'production') {
    throw new AppError('feature_disabled', 'Demo data cannot be seeded in production.');
  }
  const { seedDemo } = await import('../testing/seed');
  return seedDemo(ctx);
}
