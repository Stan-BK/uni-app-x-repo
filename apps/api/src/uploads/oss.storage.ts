import OSS from "ali-oss";
import {
  objectKey,
  type ObjectStorage,
  type ObjectStoragePutInput,
  type OssEnvConfig,
} from "./object-storage";

export class OssPutError extends Error {
  readonly cause: unknown;

  constructor(cause: unknown) {
    super("OSS_PUT_FAILED");
    this.name = "OssPutError";
    this.cause = cause;
  }
}

export class OssStorage implements ObjectStorage {
  constructor(
    private readonly config: OssEnvConfig,
    private readonly client: Pick<OSS, "put">,
  ) {}

  static fromEnv(config: OssEnvConfig): OssStorage {
    const client = new OSS({
      region: config.region,
      bucket: config.bucket,
      accessKeyId: config.accessKeyId,
      accessKeySecret: config.accessKeySecret,
      secure: true,
    });
    return new OssStorage(config, client);
  }

  async put(input: ObjectStoragePutInput): Promise<{ url: string }> {
    const key = objectKey(input.kind, input.filename, this.config.keyPrefix);
    try {
      await this.client.put(key, input.buffer, {
        headers: { "Content-Type": input.contentType },
      });
    } catch (err) {
      throw new OssPutError(err);
    }
    return { url: `${this.config.publicBaseUrl}/${key}` };
  }
}
