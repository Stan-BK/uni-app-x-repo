import { afterEach, describe, expect, it, vi } from "vitest";
import { WeixinClient } from "./weixin.client";

function client(
  values: Record<string, string | undefined> = {
    WEIXIN_APPID: "wx-app",
    WEIXIN_SECRET: "wx-secret",
  },
) {
  return new WeixinClient({
    get: (key: string) => values[key],
  } as never);
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("WeixinClient.getPhoneNumber", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exchanges a phone code with a client-credential token", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ access_token: "tok", expires_in: 7200 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          errcode: 0,
          errmsg: "ok",
          phone_info: {
            phoneNumber: "+8613800138000",
            purePhoneNumber: "13800138000",
            countryCode: "86",
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(client().getPhoneNumber("phone-code")).resolves.toEqual({
      purePhoneNumber: "13800138000",
      countryCode: "86",
    });

    const tokenUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(tokenUrl).toContain("/cgi-bin/token");
    expect(tokenUrl).toContain("grant_type=client_credential");
    expect(tokenUrl).toContain("appid=wx-app");
    expect(tokenUrl).toContain("secret=wx-secret");

    const phoneCall = fetchMock.mock.calls[1];
    const phoneUrl = String(phoneCall?.[0]);
    expect(phoneUrl).toContain("/wxa/business/getuserphonenumber");
    expect(phoneUrl).toContain("access_token=tok");
    expect(JSON.parse((phoneCall?.[1] as RequestInit).body as string)).toEqual({
      code: "phone-code",
    });
  });

  it("reuses a cached access token", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/cgi-bin/token")) {
        return jsonResponse({ access_token: "tok", expires_in: 7200 });
      }
      return jsonResponse({
        errcode: 0,
        phone_info: { purePhoneNumber: "13800138000", countryCode: 86 },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const weixin = client();
    await weixin.getPhoneNumber("code-a");
    await weixin.getPhoneNumber("code-b");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/cgi-bin/token");
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("getuserphonenumber");
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain("getuserphonenumber");
  });

  it("refreshes the token once when Weixin says it is invalid", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ access_token: "old", expires_in: 7200 }),
      )
      .mockResolvedValueOnce(jsonResponse({ errcode: 40001, errmsg: "invalid" }))
      .mockResolvedValueOnce(
        jsonResponse({ access_token: "new", expires_in: 7200 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          errcode: 0,
          phone_info: { purePhoneNumber: "13800138000", countryCode: "86" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(client().getPhoneNumber("phone-code")).resolves.toEqual({
      purePhoneNumber: "13800138000",
      countryCode: "86",
    });
    expect(String(fetchMock.mock.calls[3]?.[0])).toContain("access_token=new");
  });

  it("fails with a message that does not include the phone number", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({ access_token: "tok", expires_in: 7200 }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            errcode: 40029,
            errmsg: "invalid code for 13800138000",
          }),
        ),
    );

    await expect(client().getPhoneNumber("phone-code")).rejects.toMatchObject({
      status: 502,
      message: "获取微信手机号失败",
    });
  });

  it("fails when the network request throws", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("socket hang up")),
    );

    await expect(client().getPhoneNumber("phone-code")).rejects.toMatchObject({
      status: 502,
      message: "获取微信手机号失败",
    });
  });

  it("fails when Weixin credentials are missing", async () => {
    await expect(
      client({ WEIXIN_APPID: "", WEIXIN_SECRET: "" }).getPhoneNumber("code"),
    ).rejects.toMatchObject({
      status: 500,
      message: "Weixin credentials are not configured",
    });
  });
});
