import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

export type WeixinSession = {
  openid: string;
  session_key?: string;
  unionid?: string;
};

export type WeixinPhoneInfo = {
  purePhoneNumber: string;
  countryCode: string;
};

type WeixinErrorBody = {
  errcode?: number;
  errmsg?: string;
};

type TokenBody = WeixinErrorBody & {
  access_token?: string;
  expires_in?: number;
};

type PhoneBody = WeixinErrorBody & {
  phone_info?: {
    purePhoneNumber?: string;
    countryCode?: string | number;
  };
};

const TOKEN_INVALID_ERRCODES = new Set([40001, 40014, 42001]);
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const PHONE_FAILURE = "获取微信手机号失败";

@Injectable()
export class WeixinClient {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly config: ConfigService) {}

  async getPhoneNumber(code: string): Promise<WeixinPhoneInfo> {
    return this.fetchPhoneNumber(code, true);
  }

  async code2Session(code: string): Promise<WeixinSession> {
    const appid = this.config.get<string>("WEIXIN_APPID");
    const secret = this.config.get<string>("WEIXIN_SECRET");
    if (!appid || !secret) {
      throw new HttpException(
        "Weixin credentials are not configured",
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const url = new URL("https://api.weixin.qq.com/sns/jscode2session");
    url.searchParams.set("appid", appid);
    url.searchParams.set("secret", secret);
    url.searchParams.set("js_code", code);
    url.searchParams.set("grant_type", "authorization_code");

    let body: WeixinSession & WeixinErrorBody;
    try {
      const res = await fetch(url);
      body = (await res.json()) as WeixinSession & WeixinErrorBody;
    } catch {
      throw new HttpException(
        "Failed to reach Weixin jscode2session",
        HttpStatus.BAD_GATEWAY,
      );
    }

    if (body.errcode || !body.openid) {
      throw new HttpException(
        `Weixin login failed: ${body.errmsg ?? "unknown error"} (${body.errcode ?? "no openid"})`,
        HttpStatus.BAD_GATEWAY,
      );
    }

    return {
      openid: body.openid,
      session_key: body.session_key,
      unionid: body.unionid,
    };
  }

  private async fetchPhoneNumber(
    code: string,
    allowRetry: boolean,
  ): Promise<WeixinPhoneInfo> {
    const accessToken = await this.getAccessToken();
    const url = new URL(
      "https://api.weixin.qq.com/wxa/business/getuserphonenumber",
    );
    url.searchParams.set("access_token", accessToken);

    let body: PhoneBody;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      body = (await res.json()) as PhoneBody;
    } catch {
      throw new HttpException(PHONE_FAILURE, HttpStatus.BAD_GATEWAY);
    }

    if (body.errcode) {
      if (allowRetry && TOKEN_INVALID_ERRCODES.has(body.errcode)) {
        this.token = null;
        return this.fetchPhoneNumber(code, false);
      }
      throw new HttpException(PHONE_FAILURE, HttpStatus.BAD_GATEWAY);
    }

    const phone = body.phone_info?.purePhoneNumber;
    if (!phone) {
      throw new HttpException(PHONE_FAILURE, HttpStatus.BAD_GATEWAY);
    }
    const country = body.phone_info?.countryCode;
    return {
      purePhoneNumber: phone,
      countryCode: country == null ? "" : String(country),
    };
  }

  private async getAccessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) {
      return this.token.value;
    }
    const appid = this.config.get<string>("WEIXIN_APPID");
    const secret = this.config.get<string>("WEIXIN_SECRET");
    if (!appid || !secret) {
      throw new HttpException(
        "Weixin credentials are not configured",
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    const url = new URL("https://api.weixin.qq.com/cgi-bin/token");
    url.searchParams.set("grant_type", "client_credential");
    url.searchParams.set("appid", appid);
    url.searchParams.set("secret", secret);

    let body: TokenBody;
    try {
      const res = await fetch(url);
      body = (await res.json()) as TokenBody;
    } catch {
      throw new HttpException(PHONE_FAILURE, HttpStatus.BAD_GATEWAY);
    }
    if (body.errcode || !body.access_token) {
      throw new HttpException(PHONE_FAILURE, HttpStatus.BAD_GATEWAY);
    }
    const ttlMs = Math.max(
      (body.expires_in ?? 7200) * 1000 - TOKEN_REFRESH_MARGIN_MS,
      0,
    );
    this.token = { value: body.access_token, expiresAt: Date.now() + ttlMs };
    return body.access_token;
  }
}
