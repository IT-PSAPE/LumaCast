export function sha256File(filePath: string): Promise<string>;
export function fileMatchesSha256(filePath: string, expectedSha256: string): Promise<boolean>;
export function createStagingDirectory(destinationDirectory: string): Promise<string>;
export function previousDirectoryPath(destinationDirectory: string): string;
export function acquireStagingLock(destinationDirectory: string): Promise<() => Promise<void>>;
export function recoverStagedDirectory(destinationDirectory: string): Promise<void>;
export function publishStagedDirectory(stagingDirectory: string, destinationDirectory: string): Promise<void>;
