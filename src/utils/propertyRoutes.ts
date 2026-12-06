import type { Property } from "@/services/firestore/properties";
import { buildPropertyBaseSlug } from "./propertySlug";

export const getPropertyDetailPath = (
  property: Pick<Property, "id" | "slug" | "title" | "location" | "status">
) => {
  const segment = property.slug || (property.title ? buildPropertyBaseSlug(property) : property.id);
  if (!segment) return "/sales";

  const status = String(property.status || "").toLowerCase();
  const isRental = ["for-rent", "for rent"].includes(status);
  const route = isRental ? "rentals" : "sales";

  return `/${route}/${encodeURIComponent(segment)}`;
};
