import { FIREBASE_CONFIG } from "../src/config/firebase-config.js";
import { appendLocation, formatListingLead } from "../src/utils/propertySlug.js";
import {
  BOT_USER_AGENT,
  SITE_URL,
  asAbsoluteImage,
  decodeFields,
  escapeHtml,
  fetchRestCollectionByStatuses,
  htmlResponse,
  injectMetadata,
  makeMetaDescription,
  renderListingItems,
} from "./_firestore.js";

const PROJECTS_TITLE = "Off-Plan Real Estate Projects in Nairobi | Nikas Realty";
const PROJECTS_DESCRIPTION =
  "Explore off-plan apartments and new real estate developments in Nairobi. Compare locations, unit types, amenities and prices with Nikas Realty.";

const getProject = async (slug) => {
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID || FIREBASE_CONFIG.projectId;
  const apiKey = process.env.VITE_FIREBASE_API_KEY || FIREBASE_CONFIG.apiKey;
  const endpoint = new URL(
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:runQuery`
  );
  endpoint.searchParams.set("key", apiKey);

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "projects" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: "slug" },
                  op: "EQUAL",
                  value: { stringValue: slug },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: "status" },
                  op: "EQUAL",
                  value: { stringValue: "published" },
                },
              },
            ],
          },
        },
        limit: 1,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Firestore project lookup failed with HTTP ${response.status}`);
  }

  const results = await response.json();
  const document = results.find((result) => result.document)?.document;
  return document ? decodeFields(document.fields) : null;
};

const getProjectMetadata = (project, slug) => {
  const location = project.neighborhood || project.location || "Nairobi";
  const configurations = project.configurations || [];
  const unitTypes = configurations
    .map((unit) => unit.unitTitle || unit.unitName ||
      (unit.bedrooms ? `${unit.bedrooms} Bedroom ${unit.propertyType}` : unit.propertyType))
    .filter(Boolean);
  const startingPrice = Number(project.startingPrice);
  const placeName = appendLocation(project.name, location);
  const generatedTitle = `${placeName}: ${unitTypes.join(", ") || "Apartments"} (From KES ${Number.isFinite(startingPrice) ? startingPrice.toLocaleString("en-KE") : "Price on request"})`;
  const lead = formatListingLead(project.name, location);
  const generatedDescription = (
    project.shortDescription
      ? `${project.shortDescription} Explore pricing, floor plans, amenities and payment options for ${lead}.`
      : `Explore ${lead}. View pricing, floor plans, amenities and payment options with Nikas Realty.`
  ).replace(/\s+/g, " ").trim().slice(0, 160);
  const description = project.seo?.metaDescription?.trim() || generatedDescription;
  const canonicalUrl = `${SITE_URL}/projects/${encodeURIComponent(slug)}`;
  const image = asAbsoluteImage(project.seo?.socialSharingImage || project.featuredImage || project.gallery?.[0]);
  const title = project.seo?.seoTitle?.trim() || generatedTitle;

  return {
    title,
    description,
    canonicalUrl,
    image,
    bodyHtml: `<main><nav aria-label="Breadcrumb"><a href="/">Home</a> · <a href="/projects">Projects</a> · ${escapeHtml(project.name)}</nav><article><h1>${escapeHtml(project.name)} — ${escapeHtml(location)}</h1><p>${escapeHtml(project.shortDescription || description)}</p><p>${escapeHtml(project.fullDescription || "")}</p><p><a href="/projects">Browse all projects</a></p></article></main>`,
    schema: {
      "@context": "https://schema.org",
      "@type": "RealEstateListing",
      name: project.name,
      description: project.shortDescription || description,
      url: canonicalUrl,
      image: (project.gallery?.length
        ? [project.featuredImage, ...project.gallery]
        : [project.featuredImage || image])
        .filter(Boolean)
        .map(asAbsoluteImage),
      offers: {
        "@type": "AggregateOffer",
        priceCurrency: "KES",
        lowPrice: Number.isFinite(startingPrice) ? startingPrice : undefined,
        offerCount: configurations.length || 1,
        availability: "https://schema.org/InStock",
      },
      address: {
        "@type": "PostalAddress",
        addressLocality: location,
        addressRegion: project.county || project.location || "Nairobi",
        addressCountry: project.country || "KE",
      },
    },
    noindex: project.seo?.searchEngineIndexing === "noindex",
  };
};

export const config = { runtime: "edge" };

export default async function handler(request) {
  if (!BOT_USER_AGENT.test(request.headers.get("user-agent") || "")) {
    return new Response("Not found", { status: 404 });
  }

  const requestUrl = new URL(request.url);
  const slug = requestUrl.searchParams.get("slug");

  try {
    const shellResponse = await fetch(new URL("/index.html", request.url));
    if (!shellResponse.ok) {
      throw new Error(`Failed to load the application HTML with HTTP ${shellResponse.status}`);
    }
    const html = await shellResponse.text();

    if (!slug) {
      const published = await fetchRestCollectionByStatuses("projects", ["published"], [
        "name", "slug", "location", "neighborhood", "shortDescription", "startingPrice", "seo", "publishedAt", "createdAt",
      ]);
      const items = published
        .filter((p) => p.slug && p.name && p.seo?.searchEngineIndexing !== "noindex")
        .sort((a, b) => new Date(b.publishedAt || b.createdAt || 0).getTime() - new Date(a.publishedAt || a.createdAt || 0).getTime())
        .map((p) => ({
          name: p.name,
          location: p.neighborhood ? `${p.neighborhood}, ${p.location}` : p.location,
          path: `/projects/${encodeURIComponent(p.slug)}`,
          price: p.startingPrice ? `From KES ${Number(p.startingPrice).toLocaleString("en-KE")}` : "",
          description: makeMetaDescription(p.shortDescription, p.name, p.location || "Kenya"),
        }));

      return htmlResponse(injectMetadata(html, {
        title: PROJECTS_TITLE,
        description: PROJECTS_DESCRIPTION,
        canonicalUrl: `${SITE_URL}/projects`,
        image: `${SITE_URL}/logo.png`,
        schema: {
          "@context": "https://schema.org",
          "@type": "CollectionPage",
          name: PROJECTS_TITLE,
          description: PROJECTS_DESCRIPTION,
          url: `${SITE_URL}/projects`,
          hasPart: items.map((item) => ({
            "@type": "RealEstateListing",
            name: item.name,
            url: `${SITE_URL}${item.path}`,
          })),
        },
        bodyHtml: `<main><h1>${escapeHtml(PROJECTS_TITLE)}</h1><ul>${renderListingItems(items)}</ul><nav aria-label="Main navigation"><a href="/">Home</a> · <a href="/projects">Projects</a> · <a href="/sales">Sales</a> · <a href="/rentals">Rentals</a> · <a href="/blog">Blog</a></nav></main>`,
      }));
    }

    if (slug.length > 200 || !/^[a-z0-9-]+$/i.test(slug)) {
      return htmlResponse(injectMetadata(html, {
        title: "Project Not Found | Nikas Realty",
        description: "The requested real estate development is not available.",
        canonicalUrl: `${SITE_URL}/projects`,
        image: `${SITE_URL}/logo.png`,
        noindex: true,
        schema: {
          "@context": "https://schema.org",
          "@type": "WebPage",
          name: "Project Not Found | Nikas Realty",
        },
      }), 404, true);
    }

    const project = await getProject(slug);
    if (!project || !project.name) {
      return htmlResponse(injectMetadata(html, {
        title: "Project Not Found | Nikas Realty",
        description: "The requested real estate development is not available.",
        canonicalUrl: `${SITE_URL}/projects/${encodeURIComponent(slug)}`,
        image: `${SITE_URL}/logo.png`,
        noindex: true,
        schema: {
          "@context": "https://schema.org",
          "@type": "WebPage",
          name: "Project Not Found | Nikas Realty",
        },
      }), 404, true);
    }

    const metadata = getProjectMetadata(project, slug);
    return htmlResponse(injectMetadata(html, metadata), 200, metadata.noindex);
  } catch (error) {
    console.error("Failed to render crawler metadata:", error);
    return new Response("Unable to render project metadata", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
