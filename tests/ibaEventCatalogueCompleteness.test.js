import { describe, expect, it } from "vitest";
import { isIbaEventCatalogueComplete } from "../src/ibaEventCatalogueCompleteness";

describe("IBA event catalogue completeness", () => {
  it("accepts a listing without pagination controls", () => {
    expect(isIbaEventCatalogueComplete('<div class="event-card">Open</div>')).toBe(true);
  });
  it("does not treat a paginated first page as complete", () => {
    expect(isIbaEventCatalogueComplete('<div class="pagination"><a href="/Events?page=2" rel="next">Next</a></div>')).toBe(false);
    expect(isIbaEventCatalogueComplete('<div class="pager"><a href="/Events?page=2">Next</a></div>')).toBe(false);
  });
});
