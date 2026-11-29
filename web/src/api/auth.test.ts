import { afterEach, describe, expect, it, vi } from "vitest";

import { TOKEN_KEY, readStoredToken, storeToken, takeLaunchCode } from "./auth";
import { authToken } from "./client";

function fakeLocation(hash: string) {
  return { hash, pathname: "/", search: "?x=1" } as Location;
}

afterEach(() => {
  storeToken(null);
});

describe("launch links", () => {
  it("takes the code from the fragment and removes it from the address bar", () => {
    const history = { state: null, replaceState: vi.fn() } as unknown as History;
    const code = "a".repeat(64);
    expect(takeLaunchCode(fakeLocation(`#launch=${code}`), history)).toBe(code);
    expect(history.replaceState).toHaveBeenCalledWith(null, "", "/?x=1");
  });

  it("drops malformed fragments without using them", () => {
    const history = { state: null, replaceState: vi.fn() } as unknown as History;
    expect(takeLaunchCode(fakeLocation("#launch=<script>"), history)).toBeNull();
    expect(history.replaceState).toHaveBeenCalledOnce();
    expect(takeLaunchCode(fakeLocation(""), history)).toBeNull();
    expect(history.replaceState).toHaveBeenCalledOnce();
  });
});

describe("token storage", () => {
  it("keeps the token in memory and in storage", () => {
    storeToken("abc");
    expect(authToken()).toBe("abc");
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe("abc");
    expect(readStoredToken()).toBe("abc");
    storeToken(null);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it("survives storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    } as unknown as Storage;
    expect(readStoredToken(broken)).toBeNull();
    expect(() => storeToken("abc", broken)).not.toThrow();
    expect(authToken()).toBe("abc");
  });
});
