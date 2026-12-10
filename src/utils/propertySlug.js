const ACRONYMS = new Set([
  "DSQ",
  "KES",
  "KSH",
  "USD",
  "EUR",
  "GBP",
  "CBD",
  "UN",
  "JKIA",
  "SGR",
  "SQM",
  "SQFT",
  "VIP",
  "CCTV",
  "AC",
  "TV",
  "BBQ",
  "ID",
  "ROI",
  "NSSF",
  "NHIF",
  "KPLC",
]);

const LOWER_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "near",
  "of",
  "off",
  "on",
  "or",
  "per",
  "plus",
  "the",
  "to",
  "with",
]);

const isPredominantlyUpper = (text, minLetters = 6, threshold = 0.78) => {
  const letters = text.match(/[A-Za-z]/g) || [];
  if (letters.length < minLetters) return false;
  const upper = letters.filter((c) => c === c.toUpperCase()).length;
  return upper / letters.length >= threshold;
};

const toSmartTitleWord = (word, isFirstOrAfterPunct) => {
  if (!word) return word;
  // Handle hyphenated tokens like READY-TO-MOVE-IN or 4-BEDROOM
  if (word.includes("-")) {
    const parts = word.split("-");
    return parts
      .map((part, idx) =>
        toSmartTitleWord(part, (isFirstOrAfterPunct && idx === 0) || idx === parts.length - 1)
      )
      .join("-");
  }
  const match = word.match(/^([^A-Za-z0-9]*)([A-Za-z0-9]+)([^A-Za-z0-9]*)$/);
  if (!match) return word;
  const [, prefix, core, suffix] = match;
  const upper = core.toUpperCase();
  if (ACRONYMS.has(upper)) {
    return `${prefix}${upper === "KSH" ? "KSh" : upper}${suffix}`;
  }
  const lower = core.toLowerCase();
  if (!isFirstOrAfterPunct && LOWER_WORDS.has(lower)) {
    return `${prefix}${lower}${suffix}`;
  }
  // Mixed alphanumeric like "4Bedroom" or "1st"
  return `${prefix}${lower.charAt(0).toUpperCase()}${lower.slice(1)}${suffix}`;
};

export const normalizePropertyTitle = (title) => {
  const cleaned = String(title || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (!isPredominantlyUpper(cleaned, 6, 0.78)) return cleaned;

  const tokens = cleaned.split(" ");
  let afterPunct = true;
  return tokens
    .map((token, idx) => {
      const result = toSmartTitleWord(token, idx === 0 || afterPunct);
      afterPunct = /[:–—\-|(\[]$/.test(token) || /^[:–—\-|]$/.test(token);
      return result;
    })
    .join(" ");
};

export const normalizePropertyDescription = (description) => {
  const raw = String(description || "");
  if (!raw.trim()) return raw;

  const lines = raw.split(/\r?\n/);
  let normalizedOpening = false;
  return lines
    .map((line) => {
      if (normalizedOpening) return line;
      const trimmed = line.trim();
      if (!trimmed) return line;
      normalizedOpening = true;
      if (!isPredominantlyUpper(trimmed, 8, 0.85)) return line;
      // Convert all-caps opening heading/line to clean Title Case preserving acronyms
      const leading = line.slice(0, line.indexOf(trimmed));
      return leading + normalizePropertyTitle(trimmed);
    })
    .join("\n");
};

export const slugifyText = (text) =>
  String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

const containsPlace = (title, place) => {
  const loc = String(place || "").trim();
  if (loc.length < 3) return false;
  const escaped = loc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, "i").test(String(title || ""));
};

export const locationAlreadyInTitle = (title, location) => {
  const loc = String(location || "").trim();
  if (!loc) return false;
  const primary = loc.split(",")[0].trim();
  return containsPlace(title, loc) || containsPlace(title, primary);
};

export const appendLocation = (name, location, separator = " ") => {
  const cleanName = String(name || "").replace(/\s+/g, " ").trim();
  const loc = String(location || "").trim();
  if (!cleanName) return loc;
  if (!loc || locationAlreadyInTitle(cleanName, loc)) return cleanName;
  return `${cleanName}${separator}${loc}`;
};

export const formatListingLead = (name, location) =>
  appendLocation(name || "Property", location, " in ") || "Property";

export const formatListingTitle = (name, location) =>
  `${formatListingLead(name, location)} | Nikas Realty`;

export const buildPropertyBaseSlug = (property) => {
  // If the stored slug looks like a random document ID (alphanumeric, no hyphens, 20+ chars),
  // ignore it and generate from title+location instead. This prevents ID-based URLs
  // like /rentals/0J3wkTrAuMCBP0FmuYfD from being served as canonical URLs.
  const storedSlug = property?.slug;
  if (storedSlug) {
    const clean = slugifyText(storedSlug);
    if (clean && !isDocumentIdLike(clean)) {
      return clean;
    }
  }
  const title = normalizePropertyTitle(property?.title || "property");
  const location = String(property?.location || "").trim();
  const includeLocation = location && !locationAlreadyInTitle(title, location);
  const raw = includeLocation ? `${title} ${location}` : title;
  let slug = slugifyText(raw) || "property";
  if (slug.length > 80) {
    const cut = slug.slice(0, 80);
    const lastDash = cut.lastIndexOf("-");
    slug = lastDash > 35 ? cut.slice(0, lastDash) : cut.replace(/-+$/g, "");
  }
  return slug;
};

/**
 * Detects Firestore document IDs used as slugs.
 * Document IDs are typically alphanumeric, no hyphens, 20+ characters.
 */
const isDocumentIdLike = (slug) => {
  return /^[a-z0-9]{20,}$/.test(slug) && !slug.includes("-");
};

const toTimestamp = (value) => {
  if (!value) return 0;
  if (typeof value === "number") return value;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? 0 : ms;
};

/**
 * Deterministically assign collision-free slugs to a collection of properties.
 * Sorting by createdAt ascending (with ID as tie-breaker) ensures older listings
 * never change slugs when new properties with similar titles are added.
 */
export const assignUniquePropertySlugs = (properties = []) => {
  const sorted = [...properties].sort((a, b) => {
    const diff = toTimestamp(a?.createdAt) - toTimestamp(b?.createdAt);
    if (diff !== 0) return diff;
    return String(a?.id || "").localeCompare(String(b?.id || ""));
  });
  const used = new Map();
  const slugById = new Map();

  for (const prop of sorted) {
    const base = buildPropertyBaseSlug(prop);
    const count = (used.get(base) || 0) + 1;
    used.set(base, count);
    const uniqueSlug = count === 1 ? base : `${base}-${count}`;
    if (prop?.id) {
      slugById.set(prop.id, uniqueSlug);
    }
  }

  return properties.map((prop) => ({
    ...prop,
    slug: (prop?.id && slugById.get(prop.id)) || buildPropertyBaseSlug(prop),
  }));
};
