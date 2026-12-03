import { IsNotEmpty, IsString } from "class-validator";

export class BindWeixinPhoneDto {
  @IsString()
  @IsNotEmpty()
  code!: string;
}
