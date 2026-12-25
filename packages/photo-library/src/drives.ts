import { stat } from "node:fs/promises";
import { homedir } from "node:os";

export const driveOf = (path: string) => stat(path).then((info) => info.dev, () => undefined);
/** The drive that does not go away: the one with the person's own folder. */
export const systemDrive = () => driveOf(homedir());
export const there = (path: string) => stat(path).then(() => true, () => false);
