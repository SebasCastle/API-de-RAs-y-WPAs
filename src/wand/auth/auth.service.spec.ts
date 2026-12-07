import { AxiosInstance } from "axios";
import { ConfigService } from "@nestjs/config";
import { AuthService } from "./auth.service";
import { SessionService } from "./session.service";
import { WandCredentialStore } from "./wand-credential-store.service";

/** ConfigService falso con el endpoint de inicio requerido por AuthService. */
const fakeConfig = {
  get: (key: string) =>
    key === "WAND_ENDPOINT_INICIO" ? "/wand/wandui/app/wand/checkout" : undefined,
} as unknown as ConfigService;

describe("AuthService", () => {
  it("shares one in-flight login between concurrent callers", async () => {
    let resolveCheckout: (() => void) | undefined;
    const checkout = new Promise<void>((resolve) => {
      resolveCheckout = resolve;
    });
    const get = jest.fn(async () => checkout);
    const post = jest
      .fn()
      .mockResolvedValueOnce({
        data: { operation: "login_success" },
        headers: {},
        status: 200,
      })
      .mockResolvedValueOnce({ data: { agentId: "98290" } })
      .mockResolvedValueOnce({ data: {}, status: 200 });
    const markLoggedIn = jest.fn();
    const client = {
      get,
      post,
    } as unknown as AxiosInstance;
    const session = {
      isLogged: jest.fn(() => false),
      isSessionExpired: jest.fn(() => true),
      getAgentId: jest.fn(() => null),
      clear: jest.fn(),
      getClient: jest.fn(() => client),
      getBaseUrl: jest.fn(() => "https://wand-avis.prod.avisbudget.com"),
      getStation: jest.fn(() => "QU4"),
      setAgentId: jest.fn(),
      markLoggedIn,
    } as unknown as SessionService;
    const credentialStore = {
      getCredentials: jest.fn(() => ({
        username: "user",
        password: "password",
        lastPasswordChangedAt: null,
      })),
    } as unknown as WandCredentialStore;
    const auth = new AuthService(session, credentialStore, fakeConfig);

    const first = auth.login();
    const second = auth.login();
    resolveCheckout?.();

    const results = await Promise.all([first, second]);

    expect(results.every((result) => result.success)).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(3);
    expect(markLoggedIn).toHaveBeenCalledTimes(1);
  });

  it("follows a successful WebSEAL redirect without posting credentials again", async () => {
    const get = jest
      .fn()
      .mockResolvedValueOnce({ data: { operation: "login" }, headers: {} })
      .mockResolvedValueOnce({
        data: {},
        headers: {
          location:
            "https://wand-avis.prod.avisbudget.com/wand/wandui/index.html",
        },
        status: 302,
      })
      .mockResolvedValueOnce({
        data: "<html></html>",
        headers: {},
        status: 200,
      });
    const post = jest
      .fn()
      .mockResolvedValueOnce({
        data: {
          error_code: "0x38cf0421",
          error_message: "Moved Temporarily",
        },
        headers: {
          location:
            "https://wand-avis.prod.avisbudget.com/wand/wandui/app/wand/checkout",
        },
        status: 302,
      })
      .mockResolvedValueOnce({ data: { agentId: "98290" } })
      .mockResolvedValueOnce({ data: {}, status: 200 });
    const markLoggedIn = jest.fn();
    const client = {
      get,
      post,
    } as unknown as AxiosInstance;
    const session = {
      isLogged: jest.fn(() => false),
      isSessionExpired: jest.fn(() => true),
      getAgentId: jest.fn(() => null),
      clear: jest.fn(),
      getClient: jest.fn(() => client),
      getBaseUrl: jest.fn(() => "https://wand-avis.prod.avisbudget.com"),
      getStation: jest.fn(() => "QU4"),
      setAgentId: jest.fn(),
      markLoggedIn,
    } as unknown as SessionService;
    const credentialStore = {
      getCredentials: jest.fn(() => ({
        username: "user",
        password: "password",
        lastPasswordChangedAt: null,
      })),
    } as unknown as WandCredentialStore;
    const auth = new AuthService(session, credentialStore, fakeConfig);

    const result = await auth.login();

    expect(result.success).toBe(true);
    expect(get).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledTimes(3);
    expect(markLoggedIn).toHaveBeenCalledTimes(1);
  });
});
