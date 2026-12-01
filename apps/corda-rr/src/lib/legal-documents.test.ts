import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import privacyNoticeHtml from "@/content/privacy-notice.html?raw";
import termsOfServiceHtml from "@/content/terms-of-service.html?raw";
import {
  PRIVACY_CONTACT_EMAIL,
  PRIVACY_NOTICE_LAST_UPDATED,
  TERMS_CONTACT_EMAIL,
  TERMS_LAST_UPDATED,
  siteUrl,
} from "@/lib/legal-config";
import { SUBSCRIPTION_WORDING_VERSION } from "@/lib/legal-documents";
import { interpolate, renderLegalDocument } from "@/lib/legal-documents.server";
import { retiredWordingIn } from "@/lib/retired-wording";

/// sha256 of each document in src/content with its {{tokens}} unresolved, so a
/// hash tracks that document's TEXT and is unmoved by a date or URL change.
/// When one fails the wording changed: decide whether that warrants a new
/// *_LAST_UPDATED in legal-config.ts, then paste the new hash in.
const PRIVACY_NOTICE_CONTENT_HASH =
  "382a875a2d53a4f01e86536c15cb598ca7128724269f312c3b05a728c4971cef";
const TERMS_CONTENT_HASH =
  "d47ab2613f1db08ef497b12ecc888d864f3430d4d94182e59fdc2f5b2e820a85";

const PLACEHOLDER = /\{\{\w+\}\}/;
const BRACKETED = /\[[^\]]{1,60}\]/g;

/// Run `body` with SITE_URL set, then put the environment back. Assigning
/// `undefined` to a process.env key stores the STRING "undefined", which would
/// leak into later tests as the site URL, so an unset key is deleted.
function withSiteUrl(url: string, body: () => void): void {
  const previous = process.env.SITE_URL;
  process.env.SITE_URL = url;
  try {
    body();
  } finally {
    if (previous === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = previous;
  }
}

/// Assert a document's text is unchanged. On failure the message carries the
/// replacement hash, because the fix is always the same two steps: decide
/// whether the new wording warrants a new *_LAST_UPDATED, then paste this in.
function expectContentHash(label: string, html: string, pinned: string): void {
  const actual = createHash("sha256").update(html).digest("hex");
  expect(
    actual,
    `${label} text changed. Review its *_LAST_UPDATED in legal-config.ts, ` +
      `then repin:\n  "${actual}"`,
  ).toBe(pinned);
}

describe("privacy notice", () => {
  it("ships no unresolved placeholder", () => {
    const { content } = renderLegalDocument("privacy");
    expect(content).not.toMatch(PLACEHOLDER);
    expect(content.match(BRACKETED)).toBeNull();
  });

  it("names a last-updated date, site URL and contact address", () => {
    const { content } = renderLegalDocument("privacy");
    expect(content).toContain(PRIVACY_NOTICE_LAST_UPDATED);
    expect(content).toContain(siteUrl());
    expect(content).toContain(`mailto:${PRIVACY_CONTACT_EMAIL}`);
  });

  it("names R3 SPC SEZC as the operator", () => {
    const { content } = renderLegalDocument("privacy");
    expect(content).toContain("personal information by R3 SPC SEZC");
    expect(content).not.toContain("Corda Foundation");
  });

  it("names the deployed host when SITE_URL is set", () => {
    withSiteUrl("https://app.devtest.devnet.corda.xyz", () => {
      expect(renderLegalDocument("privacy").content).toContain(
        "https://app.devtest.devnet.corda.xyz",
      );
    });
  });

  it("pins the notice text so a wording change forces a date decision", () => {
    expectContentHash(
      "Privacy Notice",
      privacyNoticeHtml,
      PRIVACY_NOTICE_CONTENT_HASH,
    );
  });
});

describe("terms of service", () => {
  it("ships no unresolved placeholder", () => {
    const { content } = renderLegalDocument("terms");
    expect(content).not.toMatch(PLACEHOLDER);
    expect(content.match(BRACKETED)).toBeNull();
  });

  it("names a last-updated date, site URL and contact address", () => {
    const { content } = renderLegalDocument("terms");
    expect(content).toContain(TERMS_LAST_UPDATED);
    expect(content).toContain(siteUrl());
    expect(content).toContain(`mailto:${TERMS_CONTACT_EMAIL}`);
  });

  it("is operated by R3 SPC", () => {
    expect(renderLegalDocument("terms").content).toContain("operated by R3 SPC,");
  });

  it("numbers its sections, which the text cites by number", () => {
    const { content } = renderLegalDocument("terms");
    expect(content).toContain("SECTION 19 (DISPUTE RESOLUTION)");
    expect(content).toContain('<h2 id="section-19">19. Dispute Resolution</h2>');
  });

  it("links to the privacy notice at the configured site", () => {
    expect(renderLegalDocument("terms").content).toContain(
      `href="${siteUrl()}/privacy-policy"`,
    );
  });

  it("names each Offering Document whether or not its URL is configured", () => {
    const { content } = renderLegalDocument("terms");
    // The prose must survive an unsupplied URL — the link is the optional part.
    expect(content).toContain('the applicable Offering Memorandum (the "Offering Memorandum")');
    expect(content).toContain("the Pricing Supplement,");
    expect(content).toContain("any indenture and any supplements thereto (together,");
  });

  it("names the deployed host when SITE_URL is set", () => {
    withSiteUrl("https://app.devtest.devnet.corda.xyz", () => {
      expect(renderLegalDocument("terms").content).toContain(
        "https://app.devtest.devnet.corda.xyz",
      );
    });
  });

  it("pins the terms text so a wording change forces a date decision", () => {
    expectContentHash(
      "Terms of Service",
      termsOfServiceHtml,
      TERMS_CONTENT_HASH,
    );
  });
});

describe("offering documents", () => {
  it.each(["pricing-supplement", "offering-memorandum"] as const)(
    "%s carries no retired J.P. Morgan wording or LEI",
    (key) => {
      expect(
        retiredWordingIn(renderLegalDocument(key).content),
        `${key} contains retired wording; remove it from the document`,
      ).toEqual([]);
    },
  );

  it("the check catches each retired term, even when split by markup", () => {
    expect(retiredWordingIn("<p>J.P.&nbsp;<strong>Morgan</strong></p>")).toEqual(["J.P. Morgan"]);
    expect(retiredWordingIn("the JPM Notes")).toEqual(["JPM"]);
    expect(retiredWordingIn("LEI: xzyuut6iyn31d9k77x08")).toEqual(["old issuer LEI"]);
    expect(retiredWordingIn("<p>Corda SPC</p>")).toEqual([]);
  });
});

describe("interpolate", () => {
  it("substitutes every occurrence of a token", () => {
    expect(interpolate("{{a}} and {{a}} and {{b}}", { a: "1", b: "2" })).toBe(
      "1 and 1 and 2",
    );
  });

  it("throws on a token the caller never supplied", () => {
    expect(() => interpolate("{{missing}}", {})).toThrow("{{missing}}");
  });

  it("erases a token supplied as empty, so an optional link can be omitted", () => {
    expect(interpolate("Memorandum{{link}}, (the", { link: "" })).toBe(
      "Memorandum, (the",
    );
  });
});

describe("subscription signature wording", () => {
  // Not a literal inside `new URL(...)`: Vite would rewrite that into an asset URL.
  const RUST = "../../../investor-backend/src/routes/transactions.rs";

  it("is pinned to the investor-backend constant", () => {
    const rust = fileURLToPath(new URL(RUST, import.meta.url));
    expect(existsSync(rust), rust).toBe(true);
    const match = readFileSync(rust, "utf8").match(
      /SUBSCRIPTION_WORDING_VERSION: &str = "([^"]+)"/,
    );
    expect(match?.[1]).toBe(SUBSCRIPTION_WORDING_VERSION);
  });
});
