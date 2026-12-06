/** Extract a YouTube video ID from common URL formats. */
export const extractYouTubeVideoId = (url) => {
  const trimmed = String(url || "").trim();
  if (!trimmed) return "";

  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
    /^([a-zA-Z0-9_-]{11})$/,
  ];

  for (const pattern of patterns) {
    const match = trimmed.match(pattern);
    if (match?.[1]) return match[1];
  }

  return "";
};

export const mediaVideoId = (item) =>
  item?.youtubeVideoId || extractYouTubeVideoId(item?.youtubeUrl) || "";
