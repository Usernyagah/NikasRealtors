import {
  BOT_USER_AGENT,
  SITE_URL,
  asAbsoluteImage,
  escapeHtml,
  fetchAllPropertiesNormalized,
  fetchRestCollectionByStatuses,
  fetchRestDocById,
  formatPrice,
  htmlResponse,
  injectMetadata,
  makeMetaDescription,
  propertyPath,
  renderListingItems,
} from "./_firestore.js";
import {
  buildPropertyBaseSlug,
  compactListingPrice,
  formatListingLead,
  formatListingTitle,
  isHiddenFromSearch,
  normalizePropertyDescription,
  normalizePropertyTitle,
} from "../src/utils/propertySlug.js";

const PROPERTY_FIELDS = [
  "title", "slug", "status", "location", "description", "type", "price", "priceType",
  "priceDaily", "priceMonthly", "priceFrom", "images", "image", "gallery",
  "bedrooms", "bathrooms", "size", "featured", "offplan", "projectStage",
  "amenities", "features", "paymentOptions", "paymentPlan", "availableUnits",
  "completionDate", "createdAt", "updatedAt", "seo",
];

const PROPERTY_INDEX_FIELDS = [
  "title", "slug", "status", "location", "createdAt", "seo",
];

const newestFirst = (a, b) =>
  new Date(b.publishedAt || b.createdAt || 0).getTime() -
  new Date(a.publishedAt || a.createdAt || 0).getTime();

const toPropertyItem = (property) => ({
  name: property.title,
  location: property.location,
  path: propertyPath(property),
  price: formatPrice(property),
  description: makeMetaDescription(property.description, property.title, property.location || "Kenya"),
});

const getPropertyDetailMetadata = (property, relatedProperties = []) => {
  const location = property.location || "Kenya";
  const name = normalizePropertyTitle(property.title || "Property");
  const fullDesc = normalizePropertyDescription(property.description || "");
  const title = formatListingTitle(name, location, compactListingPrice(property));
  const bedrooms = property.bedrooms ? `${property.bedrooms} bedroom${property.bedrooms > 1 ? "s" : ""}` : "";
  const rawPrice = property.priceMonthly || property.priceDaily || property.price;
  const priceText = rawPrice ? `KES ${Number(rawPrice).toLocaleString("en-KE")}` : "";
  const details = [bedrooms, priceText].filter(Boolean).join(", ");
  const cleanedDesc = String(fullDesc).replace(/\s+/g, " ").trim();
  const description = (cleanedDesc
    ? `${formatListingLead(name, location)}${details ? ` (${details})` : ""}. ${cleanedDesc.slice(0, 100)} Browse with Nikas Realty.`
    : `Explore ${formatListingLead(name, location)} with Nikas Realty.`)
    .slice(0, 160);

  const isRental = property.status === "for-rent" || property.status === "For Rent";
  const routePrefix = isRental ? "rentals" : "sales";
  const canonicalPath = propertyPath(property) || `/${routePrefix}/${encodeURIComponent(property.slug || property.id)}`;
  const canonicalUrl = `${SITE_URL}${canonicalPath}`;
  const image = asAbsoluteImage(property.images?.[0] || property.image || property.gallery?.[0]);

  const relatedLinks = relatedProperties
    .filter((p) => p.id && p.id !== property.id && p.title && propertyPath(p))
    .slice(0, 8)
    .map((p) => `<li><a href="${escapeHtml(propertyPath(p))}">${escapeHtml(formatListingLead(p.title, p.location || "Kenya"))}</a></li>`)
    .join("");

  return {
    title,
    description,
    canonicalUrl,
    image,
    initialPropertyJson: { ...property, title: name, description: fullDesc },
    bodyHtml: `<main><nav aria-label="Breadcrumb"><a href="/">Home</a> · <a href="/${routePrefix}">${isRental ? "Rentals" : "Sales"}</a></nav><h1>${escapeHtml(name)}</h1><p>${escapeHtml(location)}</p><p>${escapeHtml(formatPrice(property) || "Price on request")}</p><p>${escapeHtml(fullDesc || description)}</p>${relatedLinks ? `<section aria-label="More Properties"><h2>More Properties in Kenya</h2><ul>${relatedLinks}</ul></section>` : ""}<p><a href="/${routePrefix}">Browse more properties</a></p></main>`,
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

export const config = { runtime: "edge" };

export default async function handler(request) {
  if (!BOT_USER_AGENT.test(request.headers.get("user-agent") || "")) {
    return new Response("Not found", { status: 404 });
  }

  const requestUrl = new URL(request.url);
  const mode = requestUrl.searchParams.get("mode") || "detail";
  const route = requestUrl.searchParams.get("route") === "rentals" ? "rentals" : "sales";
  const id = requestUrl.searchParams.get("id");

  try {
    const shellResponse = await fetch(new URL("/index.html", request.url));
    if (!shellResponse.ok) {
      throw new Error(`Failed to load HTML shell: HTTP ${shellResponse.status}`);
    }
    const html = await shellResponse.text();

    // HOMEPAGE (/) — always include latest posted properties & projects with readable slugs
    if (mode === "home") {
      try {
        const [projects, allProperties] = await Promise.all([
          fetchRestCollectionByStatuses("projects", ["published"], [
            "name", "slug", "location", "neighborhood", "shortDescription", "startingPrice", "seo", "publishedAt", "createdAt",
          ]),
          fetchAllPropertiesNormalized(PROPERTY_FIELDS),
        ]);

        const projectItems = projects
          .filter((p) => p.slug && p.name && p.seo?.searchEngineIndexing !== "noindex")
          .sort(newestFirst)
          .map((p) => ({
            name: p.name,
            location: p.neighborhood ? `${p.neighborhood}, ${p.location}` : p.location,
            path: `/projects/${encodeURIComponent(p.slug)}`,
            price: p.startingPrice ? `From KES ${Number(p.startingPrice).toLocaleString("en-KE")}` : "",
            description: makeMetaDescription(p.shortDescription, p.name, p.location || "Kenya"),
          }));

        const saleItems = allProperties.filter((p) => p.title && !isHiddenFromSearch(p) && propertyPath(p)?.startsWith("/sales/")).sort(newestFirst).map(toPropertyItem);
        const rentalItems = allProperties.filter((p) => p.title && !isHiddenFromSearch(p) && propertyPath(p)?.startsWith("/rentals/")).sort(newestFirst).map(toPropertyItem);
        const featured = [...projectItems.slice(0, 6), ...saleItems.slice(0, 24), ...rentalItems.slice(0, 12)];

        return htmlResponse(injectMetadata(html, {
          title: "Apartments & Homes for Sale and Rent in Kenya | Nikas Realty",
          description: "Find apartments, houses, maisonettes and luxury homes for sale and rent in Nairobi, Kenya with Nikas Realty.",
          canonicalUrl: SITE_URL,
          image: `${SITE_URL}/logo.png`,
          schema: {
            "@context": "https://schema.org",
            "@type": "WebPage",
            name: "Nikas Realty",
            url: SITE_URL,
            mainEntity: [...projectItems, ...saleItems, ...rentalItems].map((item) => ({
              "@type": "RealEstateListing",
              name: item.name,
              url: `${SITE_URL}${item.path}`,
            })),
          },
          bodyHtml: `<main><h1>Nikas Realty — Properties in Kenya</h1><nav aria-label="Main navigation"><a href="/projects">Projects</a> · <a href="/sales">Sales</a> · <a href="/rentals">Rentals</a> · <a href="/blog">Blog</a> · <a href="/services">Services</a> · <a href="/about">About</a> · <a href="/contact">Contact</a></nav><section aria-label="Featured Listings"><h2>Featured Properties &amp; Projects</h2><ul>${renderListingItems(featured)}</ul></section></main>`,
        }), 200);
      } catch (err) {
        console.error("Falling back to static shell for home:", err);
        return htmlResponse(html, 200);
      }
    }

    // LISTINGS (/sales or /rentals)
    if (mode === "list") {
      const isRentals = route === "rentals";
      const title = isRentals
        ? "Apartments & Houses for Rent in Nairobi, Kenya | Nikas Realty"
        : "Apartments & Homes for Sale in Nairobi, Kenya | Nikas Realty";
      const description = isRentals
        ? "Find apartments and houses for rent in Nairobi, Kenya. Browse rental listings in Westlands, Kilimani, Kileleshwa, Langata, Syokimau and other neighbourhoods with Nikas Realty."
        : "Browse apartments, houses, maisonettes and luxury homes for sale in Nairobi and across Kenya. View current Nikas Realty listings in Westlands, Kilimani, Kileleshwa, Langata, Syokimau and more.";

      try {
        const allProperties = await fetchAllPropertiesNormalized(PROPERTY_FIELDS);
        const prefix = isRentals ? "/rentals/" : "/sales/";
        const items = allProperties
          .filter((p) => p.title && !isHiddenFromSearch(p) && propertyPath(p)?.startsWith(prefix))
          .sort(newestFirst)
          .map(toPropertyItem);

        return htmlResponse(injectMetadata(html, {
          title,
          description,
          canonicalUrl: `${SITE_URL}/${route}`,
          image: `${SITE_URL}/logo.png`,
          schema: {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            name: title,
            description,
            url: `${SITE_URL}/${route}`,
            hasPart: items.map((item) => ({
              "@type": "RealEstateListing",
              name: item.name,
              url: `${SITE_URL}${item.path}`,
            })),
          },
          bodyHtml: `<main><h1>${escapeHtml(title)}</h1><ul>${renderListingItems(items)}</ul><nav aria-label="Main navigation"><a href="/">Home</a> · <a href="/projects">Projects</a> · <a href="/sales">Sales</a> · <a href="/rentals">Rentals</a> · <a href="/blog">Blog</a></nav></main>`,
        }), 200);
      } catch (err) {
        console.error(`Falling back to static /${route}/index.html:`, err);
        const staticRes = await fetch(new URL(`/${route}/index.html`, request.url));
        if (staticRes.ok) return htmlResponse(await staticRes.text(), 200);
        return htmlResponse(html, 200);
      }
    }

    // DETAIL (/sales/:slugOrId or /rentals/:slugOrId)
    if (!id || id.length > 200 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      return htmlResponse(injectMetadata(html, {
        title: "Property Not Found | Nikas Realty",
        description: "This property listing is no longer available.",
        canonicalUrl: `${SITE_URL}/${route}`,
        image: `${SITE_URL}/logo.png`,
        noindex: true,
        schema: { "@context": "https://schema.org", "@type": "WebPage", name: "Property Not Found" },
      }), 404, true);
    }

    const allPropertyIndex = await fetchAllPropertiesNormalized(PROPERTY_INDEX_FIELDS);
    let matchedEntry = allPropertyIndex.find((p) => p.slug === id) || null;
    let matchedById = false;

    if (!matchedEntry) {
      matchedEntry = allPropertyIndex.find((p) => p.id === id) || null;
      if (matchedEntry) matchedById = true;
    }

    let property = matchedEntry?.id ? await fetchRestDocById("properties", matchedEntry.id) : null;
    if (property && matchedEntry) {
      property = {
        ...property,
        title: normalizePropertyTitle(property.title),
        description: normalizePropertyDescription(property.description),
        slug: matchedEntry.slug,
      };
    }

    if (!property) {
      const direct = await fetchRestDocById("properties", id);
      if (direct && direct.title) {
        property = {
          ...direct,
          title: normalizePropertyTitle(direct.title),
          description: normalizePropertyDescription(direct.description),
          slug: direct.slug || buildPropertyBaseSlug(direct),
        };
        matchedById = true;
      }
    }

    if (!property || !property.title) {
      return htmlResponse(injectMetadata(html, {
        title: "Property Not Found | Nikas Realty",
        description: "This property listing is no longer available.",
        canonicalUrl: `${SITE_URL}/${route}/${encodeURIComponent(id)}`,
        image: `${SITE_URL}/logo.png`,
        noindex: true,
        schema: { "@context": "https://schema.org", "@type": "WebPage", name: "Property Not Found" },
      }), 404, true);
    }

    // 301 redirect legacy random-ID URLs (or wrong route prefix) directly to canonical readable slug URL
    const canonicalPath = propertyPath(property);
    if (canonicalPath && (matchedById || canonicalPath !== `/${route}/${encodeURIComponent(id)}`)) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: `${SITE_URL}${canonicalPath}`,
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
        },
      });
    }

    const isRental = property.status === "for-rent" || property.status === "For Rent";
    const prefix = isRental ? "/rentals/" : "/sales/";
    const related = allPropertyIndex
      .filter((p) => !isHiddenFromSearch(p) && propertyPath(p)?.startsWith(prefix))
      .sort(newestFirst);

    const metadata = getPropertyDetailMetadata(property, related);
    const hidden = isHiddenFromSearch(property);
    return htmlResponse(injectMetadata(html, { ...metadata, noindex: hidden }), 200, hidden);
  } catch (error) {
    console.error("Failed to render property metadata:", error);
    return new Response("Unable to render property metadata", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
