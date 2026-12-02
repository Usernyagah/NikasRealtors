import { FIREBASE_CONFIG } from "../src/config/firebase-config.js";

const SITE_URL = "https://nikasrealtors.com";
const BOT_USER_AGENT = /(Googlebot|bingbot|WhatsApp|facebookexternalhit|Twitterbot|LinkedInBot|Slackbot)/i;

const escapeHtml = (value) => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

const decodeValue = (value) => {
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

const decodeFields = (fields = {}) => Object.fromEntries(
  Object.entries(fields).map(([key, value]) => [key, decodeValue(value)])
);

const getProperty = async (id) => {
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || FIREBASE_CONFIG.projectId;
  const apiKey = process.env.VITE_FIREBASE_API_KEY || FIREBASE_CONFIG.apiKey;
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/properties/${encodeURIComponent(id)}?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Firestore property lookup failed with HTTP ${response.status}`);
  }

  const doc = await response.json();
  if (!doc.fields) return null;
  return { id, ...decodeFields(doc.fields) };
};

const formatPrice = (property) => {
  const rawPrice = property.priceMonthly || property.priceDaily || property.price || property.priceFrom;
  if (rawPrice === undefined || rawPrice === null || rawPrice === "") return "Price on request";
  const amount = typeof rawPrice === "number" ? rawPrice.toLocaleString("en-KE") : rawPrice;
  const period = property.priceMonthly ? " / Month" : property.priceDaily ? " / Day" : "";
  return `KES ${amount}${period}`;
};

const getPropertyMetadata = (property, id) => {
  const location = property.location || "Kenya";
  const name = property.title || "Property";
  const title = `${name} in ${location} | Nikas Realty`;
  const bedrooms = property.bedrooms ? `${property.bedrooms} bedroom${property.bedrooms > 1 ? "s" : ""}` : "";
  const rawPrice = property.priceMonthly || property.priceDaily || property.price;
  const priceText = rawPrice ? `KES ${Number(rawPrice).toLocaleString("en-KE")}` : "";
  const details = [bedrooms, priceText].filter(Boolean).join(", ");
  const cleanedDesc = String(property.description || "").replace(/\s+/g, " ").trim();
  const description = (cleanedDesc
    ? `${name} in ${location}${details ? ` (${details})` : ""}. ${cleanedDesc.slice(0, 100)} Browse with Nikas Realty.`
    : `Explore ${name} in ${location} with Nikas Realty.`)
    .slice(0, 160);

  const isRental = property.status === "for-rent" || property.status === "For Rent";
  const routePrefix = isRental ? "rentals" : "sales";
  const canonicalUrl = `${SITE_URL}/${routePrefix}/${encodeURIComponent(id)}`;
  const rawImage = property.images?.[0] || property.image || property.gallery?.[0] || "";
  const image = rawImage
    ? (rawImage.startsWith("http") ? rawImage : `${SITE_URL}${rawImage.startsWith("/") ? rawImage : `/${rawImage}`}`)
    : `${SITE_URL}/logo.png`;

  return {
    title,
    description,
    canonicalUrl,
    image,
    routePrefix,
    bodyHtml: `<main><nav aria-label="Breadcrumb"><a href="/">Home</a> · <a href="/${routePrefix}">${isRental ? "Rentals" : "Sales"}</a></nav><h1>${escapeHtml(name)}</h1><p>${escapeHtml(location)}</p><p>${escapeHtml(formatPrice(property))}</p><p>${escapeHtml(property.description || description)}</p><p><a href="/${routePrefix}">Browse more properties</a></p></main>`,
    schema: {
      "@context": "https://schema.org",
      "@type": "RealEstateListing",
      name,
      description,
      url: canonicalUrl,
      image,
      offers: {
        "@type": "Offer",
        priceCurrency: "KES",
        price: Number(rawPrice) || undefined,
        availability: property.status === "sold" || property.status === "Sold"
          ? "https://schema.org/SoldOut"
          : "https://schema.org/InStock",
        businessFunction: isRental ? "https://schema.org/LeaseOut" : "https://schema.org/Sell",
      },
      address: {
        "@type": "PostalAddress",
        addressLocality: location,
        addressCountry: "KE",
      },
    },
  };
};

const injectMetadata = (html, metadata, noindex = false) => {
  const { title, description, canonicalUrl, image, schema, bodyHtml } = metadata;
  const replaceTag = (source, expression, tag) => source.replace(expression, tag);
  let output = replaceTag(html, /<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(title)}</title>`);
  output = replaceTag(output, /<meta\s+name=["']description["'][^>]*>/i,
    `<meta name="description" content="${escapeHtml(description)}" />`);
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

  const safeSchema = JSON.stringify(schema).replaceAll("<", "\\u003c");
  output = output.replace(
    "</head>",
    `<script type="application/ld+json" data-nikas-seo-jsonld="true">${safeSchema}</script>\n  </head>`
  );

  if (bodyHtml) {
    output = output.replace('<div id="root"></div>', `<div id="root">${bodyHtml}</div>`);
  }

  return output;
};

const htmlResponse = (html, status = 200) => new Response(html, {
  status,
  headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
    "X-Robots-Tag": status === 404 ? "noindex, nofollow" : "index, follow",
  },
});

export const config = { runtime: "edge" };

export default async function handler(request) {
  if (!BOT_USER_AGENT.test(request.headers.get("user-agent") || "")) {
    return new Response("Not found", { status: 404 });
  }

  const requestUrl = new URL(request.url);
  const id = requestUrl.searchParams.get("id");
  const route = requestUrl.searchParams.get("route") === "rentals" ? "rentals" : "sales";

  try {
    const shellResponse = await fetch(new URL("/index.html", request.url));
    if (!shellResponse.ok) {
      throw new Error(`Failed to load HTML shell: HTTP ${shellResponse.status}`);
    }
    const html = await shellResponse.text();

    if (!id || id.length > 100 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      return htmlResponse(injectMetadata(html, {
        title: "Property Not Found | Nikas Realty",
        description: "This property listing is no longer available.",
        canonicalUrl: `${SITE_URL}/${route}`,
        image: `${SITE_URL}/logo.png`,
        schema: { "@context": "https://schema.org", "@type": "WebPage", name: "Property Not Found" },
      }, true), 404);
    }

    const property = await getProperty(id);
    if (!property || !property.title) {
      return htmlResponse(injectMetadata(html, {
        title: "Property Not Found | Nikas Realty",
        description: "This property listing is no longer available.",
        canonicalUrl: `${SITE_URL}/${route}/${encodeURIComponent(id)}`,
        image: `${SITE_URL}/logo.png`,
        schema: { "@context": "https://schema.org", "@type": "WebPage", name: "Property Not Found" },
      }, true), 404);
    }

    const metadata = getPropertyMetadata(property, id);
    return htmlResponse(injectMetadata(html, metadata, false), 200);
  } catch (error) {
    console.error("Failed to render property metadata:", error);
    return new Response("Unable to render property metadata", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
