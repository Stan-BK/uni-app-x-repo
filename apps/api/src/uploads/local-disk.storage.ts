import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import type { ObjectStorage, ObjectStoragePutInput } from "./object-storage";

export class LocalDiskStorage implements ObjectStorage {
  constructor(
    private readonly uploadsRoot: string,
    private readonly publicApiBase: string,
  ) {}

  async put(input: ObjectStoragePutInput): Promise<{ url: string }> {
    const dir = join(this.uploadsRoot, input.kind);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, input.filename), input.buffer);
    const base = this.publicApiBase.replace(/\/$/, "");
    return { url: `${base}/uploads/${input.kind}/${input.filename}` };
  }
}
