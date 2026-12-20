import { SITE_URL, htmlResponse, injectMetadata } from "./_firestore.js";

export const config = { runtime: "edge" };

const STATIC_PATHS = new Set([
  "/",
  "/about",
  "/contact",
  "/services",
  "/blog",
  "/media",
  "/sales",
  "/rentals",
  "/projects",
]);
const DYNAMIC_PATH = /^\/(?:blog|media|sales|rentals|projects)\/[^/]+$/;
const ADMIN_PATH = /^\/admin(?:\/.*)?$/;

const normalizePath = (value) => {
  if (value == null) return null;
  const cleaned = String(value).split("?")[0].split("#")[0].replace(/^\/+/, "").replace(/\/+$/, "");
  if (!cleaned) return "/";
  if (cleaned.includes("..") || cleaned.includes("\\") || !/^[a-zA-Z0-9/_\-.]+$/.test(cleaned)) return null;
  return `/${cleaned}`;
};

const isEmptyShell = (html) => /<div id="root">\s*<\/div>/i.test(html);

const stripJsonLd = (html) =>
  html.replace(/<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>\s*/gi, "");

const loadHtml = async (request, assetPath) => {
  const response = await fetch(new URL(assetPath, request.url), {
    headers: { "x-nikas-prerender": "1" },
  });
  if (!response.ok) return null;
  return response.text();
};

const notFoundHtml = (html, path) => stripJsonLd(injectMetadata(html, {
  title: "Page Not Found | Nikas Realty",
  description: "This page does not exist. Browse apartments and homes for sale and rent in Kenya with Nikas Realty.",
  canonicalUrl: `${SITE_URL}${path && path !== "/" ? path : "/404"}`,
  image: `${SITE_URL}/logo.png`,
  noindex: true,
  bodyHtml: `<main><h1>Page not found</h1><p>This page does not exist.</p><nav><a href="/">Home</a> · <a href="/sales">Properties for sale</a> · <a href="/rentals">Properties for rent</a> · <a href="/projects">Projects</a> · <a href="/blog">Blog</a></nav></main>`,
}));

export default async function handler(request) {
  if (request.headers.get("x-nikas-prerender") === "1") {
    return new Response("Not found", {
      status: 404,
      headers: { "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" },
    });
  }

  const requestUrl = new URL(request.url);
  const headerPath = request.headers.get("x-invoke-path") || request.headers.get("x-vercel-original-pathname") || "";
  const path = normalizePath(requestUrl.searchParams.get("path") ?? headerPath.replace(/^\//, ""));

  const shell = await loadHtml(request, "/index.html");
  if (!shell) {
    return new Response("Page not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "no-store",
      },
    });
  }

  if (!path) {
    return htmlResponse(notFoundHtml(shell, "/404"), 404, true);
  }

  if (ADMIN_PATH.test(path)) {
    const output = stripJsonLd(injectMetadata(shell, {
      title: "Admin | Nikas Realty",
      description: "Nikas Realty administration.",
      canonicalUrl: `${SITE_URL}/admin/login`,
      image: `${SITE_URL}/logo.png`,
      noindex: true,
    }));
    return htmlResponse(output, 200, true);
  }

  const isAppRoute = STATIC_PATHS.has(path) || DYNAMIC_PATH.test(path);
  if (!isAppRoute) {
    return htmlResponse(notFoundHtml(shell, path), 404, true);
  }

  if (path !== "/") {
    const prerender = await loadHtml(request, `${path}/index.html`);
    if (prerender && !isEmptyShell(prerender)) {
      return htmlResponse(prerender, 200, false);
    }
  }

  // A listing URL with no prerendered file must not inherit the homepage
  // title and canonical. Crawlers that miss the bot rewrite would otherwise
  // treat every listing as a copy of the homepage.
  if (DYNAMIC_PATH.test(path)) {
    const section = path.split("/")[1];
    const label = section === "blog"
      ? "Article"
      : section === "media"
        ? "Property video"
        : section === "projects"
          ? "Project"
          : "Property listing";
    const output = stripJsonLd(injectMetadata(shell, {
      title: `${label} | Nikas Realty`,
      description: "View this Nikas Realty page for apartments and homes for sale and rent in Kenya.",
      canonicalUrl: `${SITE_URL}${path}`,
      image: `${SITE_URL}/logo.png`,
    }));
    return htmlResponse(output, 200, false);
  }

  return htmlResponse(shell, 200, false);
}
