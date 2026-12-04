import { describe, it, expect } from "vitest";
import { ownerKey, ownerSubject } from "@/utils/sessionOwner";

// A session id travels through client logs and proxies, and the stored context
// holds the opener's live OAuth token — so the owner key is what stops a leaked
// session id from being enough to act as someone else.
describe("ownerKey", () => {
  it("identifies an OAuth session by subject, org and API key", () => {
    expect(ownerKey({ subject: "user-1", appId: "key-abc", organizationId: "org-1", apiKeyId: "kid-1" }))
      .toBe("sub:user-1|org:org-1|key:kid-1");
  });

  // ARAD #29: a subject-only key let the same user's token for another org or
  // key rebind a session they had opened under a different principal.
  it("separates one user's tokens for different orgs or API keys", () => {
    const base = { subject: "user-1", appId: "x", organizationId: "org-1", apiKeyId: "kid-1" };
    expect(ownerKey(base)).not.toBe(ownerKey({ ...base, organizationId: "org-2" }));
    expect(ownerKey(base)).not.toBe(ownerKey({ ...base, apiKeyId: "kid-2" }));
  });

  it("cannot be forged by a separator inside a claim", () => {
    expect(ownerKey({ subject: "a|org:b", appId: "x", organizationId: "c", apiKeyId: "d" }))
      .not.toBe(ownerKey({ subject: "a", appId: "x", organizationId: "b|org:c", apiKeyId: "d" }));
  });

  it("exposes the subject part for same-user comparisons", () => {
    const key = ownerKey({ subject: "user-1", appId: "x", organizationId: "o", apiKeyId: "k" });
    expect(ownerSubject(key)).toBe("sub:user-1");
    expect(ownerSubject("app:abc")).toBeUndefined();
  });

  it("identifies a legacy x-app-id session by its app id", () => {
    expect(ownerKey({ appId: "key-abc" })).toBe("app:key-abc");
  });

  it("is keyed on the API key's id, not the resolved key value", () => {
    // appId is the key value resolved from og_app_id. Regenerating it under the
    // same key id must not orphan a live session.
    expect(ownerKey({ subject: "user-1", appId: "key-1" }))
      .toBe(ownerKey({ subject: "user-1", appId: "key-2" }));
  });

  it("never collides across the two credential shapes", () => {
    // Without the namespace prefixes, a legacy appId equal to someone's user id
    // would resolve to the same owner.
    expect(ownerKey({ subject: "shared-value", appId: "x" }))
      .not.toBe(ownerKey({ appId: "shared-value" }));
  });

  it("separates two users holding the same app id", () => {
    expect(ownerKey({ subject: "user-1", appId: "shared-key" }))
      .not.toBe(ownerKey({ subject: "user-2", appId: "shared-key" }));
  });
});
