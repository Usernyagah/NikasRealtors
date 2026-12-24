import { FIREBASE_CONFIG } from "../src/config/firebase-config.js";
import {
  assignUniquePropertySlugs,
  buildPropertyBaseSlug,
  formatListingLead,
  normalizePropertyDescription,
  normalizePropertyTitle,
} from "../src/utils/propertySlug.js";

export const SITE_URL = "https://nikasrealtors.com";
export const BOT_USER_AGENT = /(Googlebot|Google-InspectionTool|Storebot-Google|bingbot|BingPreview|WhatsApp|facebookexternalhit|Twitterbot|LinkedInBot|Slackbot)/i;

export const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

export const escapeXml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&apos;");

export const toDate = (value) => {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString().slice(0, 10);
};

export const decodeValue = (value) => {
  if (!value || typeof value !== "object") return value;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
  return value;
};

export const decodeFields = (fields = {}) => Object.fromEntries(
  Object.entries(fields).map(([key, value]) => [key, decodeValue(value)])
);

const getCreds = () => ({
  projectId: process.env.VITE_FIREBASE_PROJECT_ID || FIREBASE_CONFIG.projectId,
  apiKey: process.env.VITE_FIREBASE_API_KEY || FIREBASE_CONFIG.apiKey,
});

export const fetchRestDocById = async (collectionName, id) => {
  const { projectId, apiKey } = getCreds();
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Firestore ${collectionName} lookup failed with HTTP ${response.status}`);
  }
  const doc = await response.json();
  if (!doc.fields) return null;
  return { id, ...decodeFields(doc.fields) };
};

export const fetchRestCollectionByStatuses = async (collectionName, statuses, fieldPaths) => {
  const { projectId, apiKey } = getCreds();
  const endpoint = new URL(
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:runQuery`
  );
  endpoint.searchParams.set("key", apiKey);

  const documents = [];
  const pageSize = 500;

  for (const status of statuses) {
    let cursor;
    while (true) {
      const structuredQuery = {
        ...(fieldPaths ? { select: { fields: fieldPaths.map((fieldPath) => ({ fieldPath })) } } : {}),
        from: [{ collectionId: collectionName }],
        where: {
          fieldFilter: {
            field: { fieldPath: "status" },
            op: "EQUAL",
            value: { stringValue: status },
          },
        },
        orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
        limit: pageSize,
        ...(cursor ? { startAt: { values: [{ referenceValue: cursor }], before: false } } : {}),
      };

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ structuredQuery }),
      });
      if (!response.ok) {
        throw new Error(`Firestore ${collectionName} query failed with HTTP ${response.status}`);
      }
      const rows = await response.json();
      const page = (rows || []).map((row) => row.document).filter(Boolean);
      documents.push(
        ...page.map((doc) => ({
          id: doc.name?.split("/").pop(),
          ...decodeFields(doc.fields),
        }))
      );
      if (page.length < pageSize) break;
      cursor = page[page.length - 1].name;
    }
  }

  return documents;
};

export const asAbsoluteImage = (image) => {
  if (!image) return `${SITE_URL}/logo.png`;
  return image.startsWith("http") ? image : `${SITE_URL}${image.startsWith("/") ? image : `/${image}`}`;
};

export const makeMetaDescription = (description, name, location) => {
  const cleaned = String(description || "").replace(/\s+/g, " ").trim();
  const value = cleaned || `Explore ${formatListingLead(name, location)} with Nikas Realty.`;
  return value.length > 160 ? `${value.slice(0, 157).trimEnd()}...` : value;
};

export const propertyPath = (property) => {
  const status = String(property.status || "").toLowerCase();
  const section = status === "for-rent" || status === "for rent"
    ? "rentals"
    : status === "for-sale" || status === "for sale"
      ? "sales"
      : null;
  const segment = property?.slug || (property?.title ? buildPropertyBaseSlug(property) : property?.id);
  return section && segment ? `/${section}/${encodeURIComponent(segment)}` : null;
};

export const fetchAllPropertiesNormalized = async (fieldPaths) => {
  const fields = fieldPaths
    ? Array.from(new Set([...fieldPaths, "title", "location", "status", "slug", "createdAt", "seo"]))
    : undefined;
  const [salesDocs, rentalDocs, soldDocs] = await Promise.all([
    fetchRestCollectionByStatuses("properties", ["for-sale", "For Sale"], fields),
    fetchRestCollectionByStatuses("properties", ["for-rent", "For Rent"], fields),
    fetchRestCollectionByStatuses("properties", ["sold", "Sold"], fields),
  ]);
  const normalized = [...salesDocs, ...rentalDocs, ...soldDocs].map((p) => ({
    ...p,
    title: normalizePropertyTitle(p.title),
    description: p.description !== undefined ? normalizePropertyDescription(p.description) : p.description,
  }));
  return assignUniquePropertySlugs(normalized);
};

export const formatPrice = (property) => {
  const rawPrice = property.priceMonthly || property.priceDaily || property.price || property.priceFrom;
  if (rawPrice === undefined || rawPrice === null || rawPrice === "") return "";
  const amount = typeof rawPrice === "number" ? rawPrice.toLocaleString("en-KE") : rawPrice;
  const period = property.priceMonthly ? " / Month" : property.priceDaily ? " / Day" : "";
  return `KES ${amount}${period}`;
};

export const renderListingItems = (items) => items.map((item) => `
      <li>
        <a href="${escapeHtml(item.path)}">${escapeHtml(item.name)}</a>
        ${item.location ? `<p>${escapeHtml(item.location)}</p>` : ""}
        ${item.price ? `<p>${escapeHtml(item.price)}</p>` : ""}
        ${item.description ? `<p>${escapeHtml(item.description)}</p>` : ""}
      </li>`).join("");

export const injectMetadata = (html, metadata) => {
  const { title, description, canonicalUrl, image, type, schema, bodyHtml, initialPropertyJson, noindex = false } = metadata;
  const replaceTag = (source, expression, tag) => source.replace(expression, tag);

  let output = replaceTag(html, /<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(title)}</title>`);
  output = replaceTag(output, /<meta\s+name=["']description["'][^>]*>/i,
    `<meta name="description" content="${escapeHtml(description)}" />`);
  if (type) {
    output = replaceTag(output, /<meta\s+property=["']og:type["'][^>]*>/i,
      `<meta property="og:type" content="${escapeHtml(type)}" />`);
  }
  output = replaceTag(output, /<meta\s+name=["']robots["'][^>]*>/i,
    noindex
      ? '<meta name="robots" content="noindex, nofollow" />'
      : '<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />');
  output = replaceTag(output, /<meta\s+name=["']googlebot["'][^>]*>/i,
    noindex
      ? '<meta name="googlebot" content="noindex, nofollow" />'
      : '<meta name="googlebot" content="index, follow" />');
  output = replaceTag(output, /<meta\s+property=["']og:title["'][^>]*>/i,
    `<meta property="og:title" content="${escapeHtml(title)}" />`);
  output = replaceTag(output, /<meta\s+property=["']og:description["'][^>]*>/i,
    `<meta property="og:description" content="${escapeHtml(description)}" />`);
  output = replaceTag(output, /<meta\s+property=["']og:url["'][^>]*>/i,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`);
  output = replaceTag(output, /<meta\s+property=["']og:image["'][^>]*>/i,
    `<meta property="og:image" content="${escapeHtml(image)}" />`);
  output = replaceTag(output, /<meta\s+name=["']twitter:title["'][^>]*>/i,
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`);
  output = replaceTag(output, /<meta\s+name=["']twitter:description["'][^>]*>/i,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`);
  output = replaceTag(output, /<meta\s+name=["']twitter:url["'][^>]*>/i,
    `<meta name="twitter:url" content="${escapeHtml(canonicalUrl)}" />`);
  output = replaceTag(output, /<meta\s+name=["']twitter:image["'][^>]*>/i,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`);
  output = replaceTag(output, /<link\s+rel=["']canonical["'][^>]*>/i,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`);

  output = output.replace(/<script\s+type=["']application\/ld\+json["']\s+data-nikas-seo-jsonld=["']true["']>[\s\S]*?<\/script>\s*/gi, "");
  output = output.replace(/<script\s+id=["']nikas-initial-property["'][^>]*>[\s\S]*?<\/script>\s*/gi, "");
  if (schema) {
    const safeSchema = JSON.stringify(schema).replaceAll("<", "\\u003c");
    output = output.replace(
      "</head>",
      `<script type="application/ld+json" data-nikas-seo-jsonld="true">${safeSchema}</script>\n  </head>`
    );
  }
  if (initialPropertyJson) {
    const safeJson = JSON.stringify(initialPropertyJson).replaceAll("<", "\\u003c");
    output = output.replace(
      "</head>",
      `<script id="nikas-initial-property" type="application/json">${safeJson}</script>\n  </head>`
    );
  }

  if (bodyHtml) {
    // The app shell has an empty #root, with the module script before <noscript>.
    // Only replace that empty node so nested markup in a prerendered page is left intact.
    output = output.replace(
      /<div id="root">\s*<\/div>/i,
      () => `<div id="root">${bodyHtml}</div>`
    );
  }

  return output;
};

export const htmlResponse = (html, status = 200, noindex = status === 404) => new Response(html, {
  status,
  headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": status >= 400
      ? "public, max-age=0, s-maxage=60"
      : "public, s-maxage=300, stale-while-revalidate=600",
    "X-Robots-Tag": noindex ? "noindex, nofollow" : "index, follow",
  },
});
