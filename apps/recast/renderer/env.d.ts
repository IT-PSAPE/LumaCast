import type { RecastApi } from '../shared/api';

declare global {
  interface Window { recast: RecastApi }
}
