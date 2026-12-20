import {
  SITE_URL,
  escapeXml,
  fetchAllPropertiesNormalized,
  fetchRestCollectionByStatuses,
  propertyPath,
  toDate,
} from "./_firestore.js";
import { isHiddenFromSearch } from "../src/utils/propertySlug.js";
import { mediaVideoId } from "../src/utils/youtubeId.js";

export const config = { runtime: "edge" };

export default async function handler(request) {
  const today = new Date().toISOString().slice(0, 10);

  try {
    const [allProjects, allProperties, allBlogs, allMedia] = await Promise.all([
      fetchRestCollectionByStatuses("projects", ["published"], [
        "name", "slug", "seo", "updatedAt", "publishedAt", "createdAt",
      ]),
      fetchAllPropertiesNormalized([
        "title", "location", "status", "slug", "seo", "updatedAt", "createdAt",
      ]),
      fetchRestCollectionByStatuses("blogs", ["published", "Published"], [
        "title", "status", "publishedAt", "createdAt", "updatedAt",
      ]),
      fetchRestCollectionByStatuses("media", ["published", "Published"], [
        "title", "status", "youtubeVideoId", "youtubeUrl", "publishedAt", "createdAt", "updatedAt",
      ]),
    ]);

    const newestFirst = (a, b) =>
      new Date(b.publishedAt || b.createdAt || 0).getTime() -
      new Date(a.publishedAt || a.createdAt || 0).getTime();

    const projects = allProjects
      .filter((p) => p.slug && p.name && p.seo?.searchEngineIndexing !== "noindex")
      .sort(newestFirst);

    const properties = allProperties
      .filter((p) => p.title && !isHiddenFromSearch(p) && propertyPath(p))
      .sort(newestFirst);

    const blogs = allBlogs
      .filter((b) => String(b.status || "").toLowerCase() === "published" && b.title && b.id)
      .sort(newestFirst);

    const media = allMedia
      .filter((m) => String(m.status || "").toLowerCase() === "published" && m.title && m.id && mediaVideoId(m))
      .sort(newestFirst);

    const staticEntries = [
      { loc: `${SITE_URL}/`, freq: "daily", priority: "1.0", lastmod: today },
      { loc: `${SITE_URL}/about`, freq: "monthly", priority: "0.6", lastmod: today },
      { loc: `${SITE_URL}/contact`, freq: "monthly", priority: "0.6", lastmod: today },
      { loc: `${SITE_URL}/projects`, freq: "daily", priority: "0.9", lastmod: today },
      { loc: `${SITE_URL}/sales`, freq: "daily", priority: "0.9", lastmod: today },
      { loc: `${SITE_URL}/rentals`, freq: "daily", priority: "0.9", lastmod: today },
      { loc: `${SITE_URL}/services`, freq: "weekly", priority: "0.7", lastmod: today },
      { loc: `${SITE_URL}/blog`, freq: "weekly", priority: "0.7", lastmod: today },
      { loc: `${SITE_URL}/media`, freq: "weekly", priority: "0.6", lastmod: today },
    ];

    const dynamicEntries = [
      ...projects.map((p) => ({
        loc: `${SITE_URL}/projects/${encodeURIComponent(p.slug)}`,
        freq: "weekly",
        priority: "0.8",
        lastmod: toDate(p.updatedAt || p.publishedAt || p.createdAt) || today,
      })),
      ...properties.map((p) => ({
        loc: `${SITE_URL}${propertyPath(p)}`,
        freq: "weekly",
        priority: "0.8",
        lastmod: toDate(p.updatedAt || p.createdAt) || today,
      })),
      ...blogs.map((b) => ({
        loc: `${SITE_URL}/blog/${encodeURIComponent(b.id)}`,
        freq: "monthly",
        priority: "0.6",
        lastmod: toDate(b.updatedAt || b.publishedAt || b.createdAt) || today,
      })),
      ...media.map((m) => ({
        loc: `${SITE_URL}/media/${encodeURIComponent(m.id)}`,
        freq: "monthly",
        priority: "0.5",
        lastmod: toDate(m.updatedAt || m.publishedAt || m.createdAt) || today,
      })),
    ];

    const entries = [...staticEntries, ...dynamicEntries];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries
      .map(
        (entry) =>
          `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>\n    <changefreq>${escapeXml(entry.freq)}</changefreq>\n    <priority>${escapeXml(entry.priority)}</priority>\n  </url>`
      )
      .join("\n")}\n</urlset>\n`;

    return new Response(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    });
  } catch (error) {
    console.error("Failed to generate live sitemap:", error);
    return new Response("Unable to generate sitemap", {
      status: 503,
      headers: { "Retry-After": "60", "Cache-Control": "no-store" },
    });
  }
}
