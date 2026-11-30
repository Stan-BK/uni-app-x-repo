import { join } from "path";
import { LocalDiskStorage } from "./local-disk.storage";
import { readOssEnv, type ObjectStorage } from "./object-storage";
import { OssStorage } from "./oss.storage";

export function createObjectStorage(opts: {
  uploadsRoot?: string;
  publicApiBase: string;
  env?: Record<string, string | undefined>;
}): ObjectStorage {
  const oss = readOssEnv(opts.env ?? process.env);
  if (oss) return OssStorage.fromEnv(oss);
  return new LocalDiskStorage(
    opts.uploadsRoot ?? join(process.cwd(), "uploads"),
    opts.publicApiBase,
  );
}
