// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { formatDate, formatGeneral, formatNumber, serialToDate } from "./sheet-format";

describe("number formats", () => {
  it("shows General without noise", () => {
    expect(formatGeneral(30)).toBe("30");
    expect(formatGeneral(0.1 + 0.2)).toBe("0.3");
    expect(formatGeneral(1234.5678)).toBe("1234.5678");
    expect(formatGeneral(1.5e12)).toBe("1.50000E+12");
    expect(formatNumber(7)).toBe("7");
    expect(formatNumber(7, "General")).toBe("7");
  });

  it("fixes decimals, groups thousands and scales percents", () => {
    expect(formatNumber(12.5, "0.00")).toBe("12.50");
    expect(formatNumber(1234567.891, "#,##0.00")).toBe("1,234,567.89");
    expect(formatNumber(1234567.891, "#,##0")).toBe("1,234,568");
    expect(formatNumber(0.25, "0%")).toBe("25%");
    expect(formatNumber(0.1234, "0.0%")).toBe("12.3%");
    expect(formatNumber(5, "000")).toBe("005");
  });

  it("keeps a currency sign and quoted text, and picks a section by sign", () => {
    expect(formatNumber(1234.5, "$#,##0.00")).toBe("$1,234.50");
    expect(formatNumber(9, '0" units"')).toBe("9 units");
    expect(formatNumber(1234.5, "[$€-407]#,##0.00")).toBe("€1,234.50");
    expect(formatNumber(-5, "0.00")).toBe("-5.00");
    expect(formatNumber(-5, "0.00;(0.00)")).toBe("(5.00)");
    expect(formatNumber(0, '0;-0;"zero"')).toBe("zero");
  });

  it("reads dates and times, with m as a month or a minute by where it stands", () => {
    const date = new Date(Date.UTC(2026, 11, 7, 14, 5, 9));
    expect(formatDate(date, "yyyy-mm-dd")).toBe("2026-12-07");
    expect(formatDate(date, "m/d/yyyy")).toBe("12/7/2026");
    expect(formatDate(date, "d-mmm-yy")).toBe("7-Dec-26");
    expect(formatDate(date, "dddd, mmmm d")).toBe("Monday, December 7");
    expect(formatDate(date, "hh:mm:ss")).toBe("14:05:09");
    expect(formatDate(date, "h:mm AM/PM")).toBe("2:05 PM");
    expect(formatDate(date)).toBe("2026-12-07 14:05");
  });

  it("turns a serial number into its date when the format is a date", () => {
    expect(serialToDate(46000).toISOString().slice(0, 10)).toBe("2025-12-09");
    expect(formatNumber(46000, "yyyy-mm-dd")).toBe("2025-12-09");
  });
});
