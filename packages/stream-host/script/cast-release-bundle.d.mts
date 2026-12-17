export interface CastReleaseConfiguration {
  url?: string;
  localPath?: string;
  sha256: string;
  token?: string;
}

export function castReleaseConfiguration(env: Record<string, string | undefined>, platform: string, arch: string): CastReleaseConfiguration;
export function fetchCastReleaseBundle(config: CastReleaseConfiguration, destination: string): Promise<void>;
export function extractCastReleaseBundle(archive: string, destination: string): Promise<void>;
