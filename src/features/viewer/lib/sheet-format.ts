// SPDX-License-Identifier: MIT
/**
 * The text of a number or a date in its cell's number format, for the formats a sheet commonly
 * carries: General, fixed decimals, thousands separators, percent, a currency sign, and the usual
 * date and time patterns. Anything it doesn't understand shows the value as General would.
 */
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** General: up to ten significant digits, an exponent when the number is very large or small. */
export function formatGeneral(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  if (Number.isInteger(n) && Math.abs(n) < 1e11) return String(n);
  const abs = Math.abs(n);
  if (abs >= 1e11 || (abs !== 0 && abs < 1e-9)) return n.toExponential(5).replace("e", "E");
  return String(Number(n.toPrecision(10)));
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** A date's text, from a Date (read in UTC, as the workbook's own serial numbers are). */
function formatDateParts(date: Date, format: string): string {
  const tokens = format.match(
    /"[^"]*"|\\.|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|A\/P|\[[^\]]*\]|./gi,
  );
  if (!tokens) return "";
  const twelve = tokens.some((t) => /^(?:am\/pm|a\/p)$/i.test(t));
  const hour = date.getUTCHours();
  const isTime = (t: string | undefined) => !!t && /^(?:hh|h|ss|s)$/i.test(t);
  const meaningful = (list: string[], from: number, step: number) => {
    for (let i = from; i >= 0 && i < list.length; i += step) {
      const t = list[i]!;
      if (/^[ :.\-/,]$/.test(t) || /^\[.*\]$/.test(t)) continue;
      return t;
    }
    return undefined;
  };
  return tokens
    .map((token, i) => {
      const lower = token.toLowerCase();
      switch (lower) {
        case "yyyy":
          return pad(date.getUTCFullYear(), 4);
        case "yy":
          return pad(date.getUTCFullYear() % 100);
        case "mmmm":
          return MONTHS[date.getUTCMonth()]!;
        case "mmm":
          return MONTHS[date.getUTCMonth()]!.slice(0, 3);
        case "mm":
        case "m": {
          // After an hour, or before a second, m is a minute; otherwise a month.
          const minute =
            isTime(meaningful(tokens, i - 1, -1)) || isTime(meaningful(tokens, i + 1, 1));
          const value = minute ? date.getUTCMinutes() : date.getUTCMonth() + 1;
          return lower === "mm" ? pad(value) : String(value);
        }
        case "dddd":
          return DAYS[date.getUTCDay()]!;
        case "ddd":
          return DAYS[date.getUTCDay()]!.slice(0, 3);
        case "dd":
          return pad(date.getUTCDate());
        case "d":
          return String(date.getUTCDate());
        case "hh":
        case "h": {
          const h = twelve ? hour % 12 || 12 : hour;
          return lower === "hh" ? pad(h) : String(h);
        }
        case "ss":
          return pad(date.getUTCSeconds());
        case "s":
          return String(date.getUTCSeconds());
        case "am/pm":
          return hour < 12 ? "AM" : "PM";
        case "a/p":
          return hour < 12 ? "A" : "P";
        default:
          if (token.startsWith('"')) return token.slice(1, -1);
          if (token.startsWith("\\")) return token.slice(1);
          if (token.startsWith("[")) return "";
          return token;
      }
    })
    .join("");
}

/** True for a format made of date and time codes (outside quotes and brackets). */
export function isDateFormat(format: string): boolean {
  const bare = format.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  return /[ymdhs]/i.test(bare) && !/^[#0?.,%\s$€£]*$/.test(bare);
}

/** A date with no format: its day, and its time too when it has one. */
function defaultDate(date: Date): string {
  const day = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  const time = date.getUTCHours() || date.getUTCMinutes() || date.getUTCSeconds();
  return time ? `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}` : day;
}

export function formatDate(date: Date, format?: string): string {
  if (Number.isNaN(date.getTime())) return "";
  const section = format?.split(";")[0];
  return section && isDateFormat(section) ? formatDateParts(date, section) : defaultDate(date);
}

/** The date a workbook's serial number stands for (day 1 is 1900-01-01, with Excel's 1900 leap-year bug). */
export const serialToDate = (serial: number): Date =>
  new Date(Math.round((serial - 25569) * 86_400_000));

const withThousands = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** `n` in `format`: its first section for a positive number, its second for a negative one, its
 *  third for zero. */
export function formatNumber(n: number, format?: string): string {
  if (!format || /^general$/i.test(format)) return formatGeneral(n);
  if (!Number.isFinite(n)) return String(n);
  const sections = format.split(";");
  const negative = n < 0 && sections.length > 1;
  const section = (n === 0 && sections[2]) || (negative ? sections[1]! : sections[0]!);
  if (isDateFormat(section)) return formatDate(serialToDate(n), section);
  // Literals around the number: quoted text, an escaped character, a [$€-407] currency sign.
  let prefix = "";
  let suffix = "";
  let core = "";
  let seenCore = false;
  const parts = section.match(/"[^"]*"|\\.|\[[^\]]*\]|_.|\*.|[#0?.,%E+-]+|./g) ?? [];
  for (const part of parts) {
    let literal: string | null = null;
    if (part.startsWith('"')) literal = part.slice(1, -1);
    else if (part.startsWith("\\")) literal = part.slice(1);
    else if (part.startsWith("[")) literal = /^\[\$([^\]-]*)/.exec(part)?.[1] ?? "";
    else if (part.startsWith("_")) literal = " ";
    else if (part.startsWith("*")) literal = "";
    else if (!/^[#0?.,%E+-]+$/.test(part)) literal = part;
    if (literal !== null) {
      if (seenCore) suffix += literal;
      else prefix += literal;
    } else {
      seenCore = true;
      core += part;
    }
  }
  // A section of text only (such as "zero") shows that text.
  if (!core) return prefix + suffix || formatGeneral(n);
  const percents = (core.match(/%/g) ?? []).length;
  const numeric = core.replace(/%/g, "");
  let value = Math.abs(n) * 100 ** percents;
  if (/E[+-]/i.test(numeric)) return formatGeneral(n);
  const [intPattern = "", fracPattern = ""] = numeric.split(".");
  const decimals = (fracPattern.match(/[0#?]/g) ?? []).length;
  const minInt = (intPattern.match(/0/g) ?? []).length;
  const grouped = intPattern.includes(",");
  // A trailing comma scales by a thousand per comma.
  const scale = /,+$/.exec(intPattern)?.[0].length ?? 0;
  if (scale) value /= 1000 ** scale;
  let [whole = "0", frac = ""] = value.toFixed(decimals).split(".");
  if (minInt === 0 && whole === "0" && decimals > 0) whole = "";
  whole = whole.padStart(minInt, "0");
  if (grouped) whole = withThousands(whole);
  // Optional decimals (#) drop trailing zeros.
  const optional = (fracPattern.match(/#/g) ?? []).length;
  if (optional) frac = frac.replace(new RegExp(`0{1,${optional}}$`), "");
  const body = frac ? `${whole}.${frac}` : whole;
  const sign = n < 0 && !negative && value !== 0 ? "-" : "";
  return `${sign}${prefix}${body}${"%".repeat(percents)}${suffix}`;
}
