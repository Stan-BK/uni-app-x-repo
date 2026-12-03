import { Transform } from "class-transformer";
import { IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { PHONE_PATTERN, REAL_NAME_MAX_LENGTH } from "@activity/shared";

export class CreateRegistrationDto {
  @IsString()
  activityId!: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MaxLength(REAL_NAME_MAX_LENGTH, { message: "姓名最长 32 个字符" })
  name?: string;

  @IsString()
  @Matches(PHONE_PATTERN)
  phone!: string;
}
