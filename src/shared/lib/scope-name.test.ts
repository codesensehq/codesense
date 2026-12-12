// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";

import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";

import { scopeNameOf, useScopeName } from "./scope-name";

const org = (slug: string, display_name: string) => ({ slug, display_name }) as Org;

describe("the scope's name", () => {
  it("is the context repo's display name, never its team's", () => {
    const orgs = [org("acme", "Acme Docs"), org("beta", "  ")];
    expect(scopeNameOf("acme:core", orgs)).toBe("Acme Docs");
    expect(scopeNameOf("acme:shared", orgs)).toBe("Acme Docs");
    // A blank display name, or a repo the store doesn't hold yet, reads as its slug.
    expect(scopeNameOf("beta:core", orgs)).toBe("beta");
    expect(scopeNameOf("gamma:core", orgs)).toBe("gamma");
  });

  it("reads again as the context repos change", () => {
    useOrgStore.setState({ orgs: [org("acme", "Acme")] });
    const { result } = renderHook(() => useScopeName("acme:core"));
    expect(result.current).toBe("Acme");
    act(() => useOrgStore.setState({ orgs: [org("acme", "Acme Docs")] }));
    expect(result.current).toBe("Acme Docs");
    expect(renderHook(() => useScopeName(null)).result.current).toBeNull();
  });
});
