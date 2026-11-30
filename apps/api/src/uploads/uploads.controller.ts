import {
  BadRequestException,
  Controller,
  Inject,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { randomUUID } from "crypto";
import type { Request } from "express";
import { UserJwtGuard } from "../common/guards/user-jwt.guard";
import { CanPublishGuard } from "../common/guards/can-publish.guard";
import {
  OBJECT_STORAGE,
  type ObjectStorage,
  type UploadKind,
} from "./object-storage";
import { OssPutError } from "./oss.storage";

const MIME_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};
const ALLOWED_MIME = new Set(Object.keys(MIME_EXT));

function imageInterceptor(maxBytes: number) {
  return FileInterceptor("file", {
    limits: { fileSize: maxBytes },
    storage: memoryStorage(),
    fileFilter: (_req, file, cb) => {
      if (!ALLOWED_MIME.has(file.mimetype)) {
        cb(new Error("仅支持 jpg / png / webp / gif 图片"), false);
        return;
      }
      cb(null, true);
    },
  });
}

@Controller("me/uploads")
@UseGuards(UserJwtGuard)
export class UploadsController {
  private readonly logger = new Logger(UploadsController.name);

  constructor(
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  private async save(
    kind: UploadKind,
    file: Express.Multer.File | undefined,
    emptyMessage: string,
  ): Promise<{ url: string }> {
    if (!file) {
      throw new BadRequestException(emptyMessage);
    }
    // 扩展名由已通过 fileFilter 的 MIME 决定，不信任客户端 originalname
    const ext = MIME_EXT[file.mimetype] ?? ".jpg";
    try {
      return await this.storage.put({
        kind,
        buffer: file.buffer,
        ext,
        contentType: file.mimetype,
        filename: `${randomUUID()}${ext}`,
      });
    } catch (e) {
      if (e instanceof OssPutError) {
        const cause = e.cause;
        const detail =
          cause instanceof Error
            ? { name: cause.name, message: cause.message }
            : { message: String(cause) };
        this.logger.error(
          JSON.stringify({
            event: "oss_put_failed",
            kind,
            ...detail,
            at: new Date().toISOString(),
          }),
        );
        throw new ServiceUnavailableException("上传失败，请重试");
      }
      throw e;
    }
  }

  @Post("cover")
  @UseGuards(CanPublishGuard)
  @UseInterceptors(imageInterceptor(5 * 1024 * 1024))
  uploadCover(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() _req: Request,
  ) {
    return this.save("covers", file, "请选择封面图片");
  }

  @Post("avatar")
  @UseInterceptors(imageInterceptor(2 * 1024 * 1024))
  uploadAvatar(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() _req: Request,
  ) {
    return this.save("avatars", file, "请选择头像图片");
  }

  @Post("community")
  @UseInterceptors(imageInterceptor(2 * 1024 * 1024))
  uploadCommunity(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() _req: Request,
  ) {
    return this.save("community", file, "请选择社区动态图片");
  }
}
