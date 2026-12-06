import {
  BOT_USER_AGENT,
  SITE_URL,
  asAbsoluteImage,
  escapeHtml,
  fetchRestDocById,
  htmlResponse,
  injectMetadata,
} from "./_firestore.js";
import { mediaVideoId } from "../src/utils/youtubeId.js";

export const config = { runtime: "edge" };

const isPublished = (doc) => String(doc?.status || "").toLowerCase() === "published";

const notFound = (html, title, canonicalUrl) => htmlResponse(injectMetadata(html, {
  title,
  description: "This page is no longer available. Browse apartments and homes with Nikas Realty.",
  canonicalUrl,
  image: `${SITE_URL}/logo.png`,
  noindex: true,
  bodyHtml: `<main><h1>${escapeHtml(title)}</h1><p><a href="/blog">Blog</a> · <a href="/media">Media</a> · <a href="/">Home</a></p></main>`,
}), 404, true);

const blogMetadata = (blog, id) => {
  const description = String(blog.summary || blog.content || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 155) || `${blog.title} — Kenya real estate insights from Nikas Realty.`;
  const canonicalUrl = `${SITE_URL}/blog/${encodeURIComponent(id)}`;
  const image = asAbsoluteImage(blog.image);
  return {
    title: `${blog.title} | Nikas Realty Blog`,
    description,
    canonicalUrl,
    image,
    type: "article",
    bodyHtml: `<main><article><h1>${escapeHtml(blog.title)}</h1><p>${escapeHtml(description)}</p><p><a href="/blog">Back to blog</a></p></article></main>`,
    schema: {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: blog.title,
      description,
      image,
      author: { "@type": "Person", name: blog.author || "Nikas Realty" },
      datePublished: blog.publishedAt || undefined,
      publisher: { "@type": "Organization", name: "Nikas Realty" },
      mainEntityOfPage: canonicalUrl,
    },
  };
};

const mediaMetadata = (item, id) => {
  const description = String(item.description || "").replace(/\s+/g, " ").trim()
    || `Watch this property video tour from Nikas Realty — apartments and homes in Kenya.`;
  const canonicalUrl = `${SITE_URL}/media/${encodeURIComponent(id)}`;
  const videoId = mediaVideoId(item);
  const image = videoId
    ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`
    : `${SITE_URL}/logo.png`;
  return {
    title: `${item.title} | Property Video Tour | Nikas Realty`,
    description: description.slice(0, 160),
    canonicalUrl,
    image,
    bodyHtml: `<main><article><h1>${escapeHtml(item.title)}</h1><p>${escapeHtml(description)}</p><p><a href="/media">More property videos</a></p></article></main>`,
    schema: {
      "@context": "https://schema.org",
      "@type": "VideoObject",
      name: item.title,
      description: description.slice(0, 160),
      thumbnailUrl: image,
      embedUrl: videoId ? `https://www.youtube.com/embed/${videoId}` : undefined,
      url: canonicalUrl,
    },
  };
};

export default async function handler(request) {
  if (!BOT_USER_AGENT.test(request.headers.get("user-agent") || "")) {
    return new Response("Not found", { status: 404 });
  }

  const requestUrl = new URL(request.url);
  const type = requestUrl.searchParams.get("type") === "media" ? "media" : "blog";
  const id = requestUrl.searchParams.get("id") || "";
  const shellResponse = await fetch(new URL("/index.html", request.url));
  if (!shellResponse.ok) {
    return new Response("Unable to render page", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const html = await shellResponse.text();
  const missingTitle = type === "media" ? "Video Not Found | Nikas Realty" : "Article Not Found | Nikas Realty";

  if (!id || id.length > 200 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    return notFound(html, missingTitle, `${SITE_URL}/${type}`);
  }

  try {
    const doc = await fetchRestDocById(type === "media" ? "media" : "blogs", id);
    if (!doc?.title || !isPublished(doc) || (type === "media" && !mediaVideoId(doc))) {
      return notFound(html, missingTitle, `${SITE_URL}/${type}/${encodeURIComponent(id)}`);
    }
    const metadata = type === "media" ? mediaMetadata(doc, id) : blogMetadata(doc, id);
    return htmlResponse(injectMetadata(html, metadata), 200, false);
  } catch (error) {
    console.error("Failed to render content metadata:", error);
    return new Response("Unable to render page", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
