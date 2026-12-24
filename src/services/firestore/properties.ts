import {
  collection,
  doc,
  getDocs,
  getDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  Timestamp
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { withTimeout, fetchRestDocById, fetchRestCollection } from './restFallback';
import {
  assignUniquePropertySlugs,
  buildPropertyBaseSlug,
  normalizePropertyDescription,
  normalizePropertyTitle,
} from '@/utils/propertySlug';

const COLLECTION_NAME = 'properties';

let allPropertiesCache: { data: Property[]; expiresAt: number } | null = null;
let inFlightAllPromise: Promise<Property[]> | null = null;
let slugIndexCache: { data: Property[]; expiresAt: number } | null = null;
let inFlightSlugIndexPromise: Promise<Property[]> | null = null;
const CACHE_TTL_MS = 60_000;

const normalizePropertyRecord = (data: Record<string, any>): Property => ({
  ...data,
  title: normalizePropertyTitle(data.title),
  description: normalizePropertyDescription(data.description),
  images: data.images || (data.image ? [data.image] : []),
} as Property);

const fetchPropertyRestById = async (id: string): Promise<Property | null> => {
  const doc = await fetchRestDocById(COLLECTION_NAME, id);
  return doc ? normalizePropertyRecord(doc) : null;
};

const fetchPropertyRestBySlug = async (slug: string): Promise<Property | null> => {
  const docs = await fetchRestCollection(COLLECTION_NAME, {
    from: [{ collectionId: COLLECTION_NAME }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'slug' },
        op: 'EQUAL',
        value: { stringValue: slug },
      },
    },
    limit: 1,
  });
  return docs[0] ? normalizePropertyRecord(docs[0]) : null;
};

const fetchSlugIndexRest = async (): Promise<Property[]> => {
  if (slugIndexCache && slugIndexCache.expiresAt > Date.now()) {
    return slugIndexCache.data;
  }
  if (!inFlightSlugIndexPromise) {
    inFlightSlugIndexPromise = fetchRestCollection(COLLECTION_NAME, {
      select: {
        fields: [
          { fieldPath: 'title' },
          { fieldPath: 'slug' },
          { fieldPath: 'location' },
          { fieldPath: 'status' },
          { fieldPath: 'createdAt' },
        ],
      },
      from: [{ collectionId: COLLECTION_NAME }],
      limit: 1000,
    })
      .then((docs) => {
        const resolved = assignUniquePropertySlugs(docs.map(normalizePropertyRecord)) as Property[];
        slugIndexCache = { data: resolved, expiresAt: Date.now() + CACHE_TTL_MS };
        return resolved;
      })
      .finally(() => {
        inFlightSlugIndexPromise = null;
      });
  }
  return inFlightSlugIndexPromise;
};

const fetchPropertiesRestAll = async (): Promise<Property[]> => {
  const docs = await fetchRestCollection(COLLECTION_NAME);
  const resolved = assignUniquePropertySlugs(docs.map(normalizePropertyRecord)) as Property[];
  allPropertiesCache = { data: resolved, expiresAt: Date.now() + CACHE_TTL_MS };
  return resolved;
};

export interface AvailableUnitItem {
  title: string;
  price: string;
}

export interface AvailableUnitCategory {
  category: string;
  units: AvailableUnitItem[];
}

export interface AvailableUnitsSection {
  title?: string;
  closingParagraph?: string;
  categories: AvailableUnitCategory[];
}

export interface PaymentPlanSection {
  title: string;
  content: string;
  paymentMethods?: Array<'cash' | 'mortgage'>;
}

export interface PropertySEO {
  seoTitle?: string;
  metaDescription?: string;
  canonicalUrl?: string;
  focusKeyword?: string;
  socialSharingImage?: string;
  searchEngineIndexing: 'index' | 'noindex';
}

export interface Property {
  id?: string;
  slug?: string;
  title: string;
  description: string;
  type: string;
  price: number | string;
  priceType?: 'exact' | 'from';
  priceDaily?: number;
  priceMonthly?: number;
  location: string;
  bedrooms?: number;
  bathrooms?: number;
  size?: string;
  status: string;
  image?: string;
  images?: string[];
  gallery?: string[];
  featured?: boolean;
  offplan?: boolean;
  completion?: string;
  projectStage?: string;
  /** @deprecated Use amenities instead */
  features?: string[];
  amenities?: string[];
  paymentOptions?: string[];
  paymentPlan?: PaymentPlanSection;
  availableUnits?: AvailableUnitsSection;
  completionDate?: string;
  createdAt?: Date;
  updatedAt?: Date;
  // SEO
  seo?: PropertySEO;
}

export const propertiesService = {
  // Get all properties with optional filters
  async getAll(filters?: {
    search?: string;
    type?: string;
    status?: string;
    location?: string;
    bedrooms?: string;
    completion?: string;
    minPrice?: number;
    maxPrice?: number;
    featured?: boolean;
    sortBy?: string;
    order?: 'asc' | 'desc';
    page?: number;
    limit?: number;
  }) {
    const applyFilterAndPage = (input: Property[]) => {
      let result = this.applyClientSideFilters(input, filters);
      if (filters?.page && filters?.limit) {
        const startIndex = (filters.page - 1) * filters.limit;
        result = result.slice(startIndex, startIndex + filters.limit);
      }
      return result;
    };

    const isUnfiltered = !filters?.type && !filters?.status && filters?.featured === undefined;
    if (isUnfiltered && allPropertiesCache && allPropertiesCache.expiresAt > Date.now()) {
      return applyFilterAndPage(allPropertiesCache.data);
    }

    if (isUnfiltered && inFlightAllPromise) {
      const shared = await inFlightAllPromise;
      return applyFilterAndPage(shared);
    }

    const executeFetch = async (): Promise<Property[]> => {
      try {
        if (import.meta.env.DEV) {
          console.log('Fetching properties with filters:', filters);
        }

        // Try optimized query first (if indexes exist)
        try {
          let q = query(collection(db, COLLECTION_NAME));

          if (filters?.type && filters.type !== 'all') {
            q = query(q, where('type', '==', filters.type));
          }
          if (filters?.status && filters.status !== 'all') {
            q = query(q, where('status', '==', filters.status));
          }
          if (filters?.featured !== undefined) {
            q = query(q, where('featured', '==', filters.featured));
          }

          if (filters?.sortBy && (!filters?.type || filters.type === 'all') && (!filters?.status || filters.status === 'all')) {
            const sortOrder = filters.order === 'desc' ? 'desc' : 'asc';
            q = query(q, orderBy(filters.sortBy, sortOrder));
          } else if (filters?.sortBy) {
            q = query(q, orderBy('createdAt', 'desc'));
          }

          const querySnapshot = await withTimeout(getDocs(q));
          let properties = assignUniquePropertySlugs(
            querySnapshot.docs.map(doc => {
              const data = doc.data();
              return normalizePropertyRecord({
                id: doc.id,
                ...data,
                createdAt: data.createdAt?.toDate(),
                updatedAt: data.updatedAt?.toDate(),
              });
            })
          ) as Property[];

          if (isUnfiltered) {
            allPropertiesCache = { data: properties, expiresAt: Date.now() + CACHE_TTL_MS };
          }

          return properties;
        } catch (indexError: any) {
          if (indexError.code === 'failed-precondition' || indexError.message?.includes('index')) {
            console.warn('Firestore composite index missing, filtering client-side:', indexError.message);
            const querySnapshot = await withTimeout(getDocs(collection(db, COLLECTION_NAME)));
            const properties = assignUniquePropertySlugs(
              querySnapshot.docs.map(doc => {
                const data = doc.data();
                return normalizePropertyRecord({
                  id: doc.id,
                  ...data,
                  createdAt: data.createdAt?.toDate(),
                  updatedAt: data.updatedAt?.toDate(),
                });
              })
            ) as Property[];
            allPropertiesCache = { data: properties, expiresAt: Date.now() + CACHE_TTL_MS };
            return properties;
          }
          throw indexError;
        }
      } catch (error: any) {
        console.error('Error fetching properties via SDK, trying REST fallback:', error);
        try {
          return await fetchPropertiesRestAll();
        } catch (restError) {
          console.error('REST fallback failed for getAll:', restError);
        }

        if (error.code === 'permission-denied') {
          throw new Error('Permission denied. Please check Firestore security rules allow read access to the "properties" collection.');
        } else if (error.code === 'unavailable') {
          throw new Error('Firestore is unavailable. Please check your internet connection and Firebase configuration.');
        } else if (error.code === 'unauthenticated') {
          throw new Error('Authentication required. Please check Firebase Auth configuration.');
        }

        throw error;
      }
    };

    const runPromise = isUnfiltered
      ? (inFlightAllPromise = executeFetch().finally(() => { inFlightAllPromise = null; }))
      : executeFetch();

    const baseList = await runPromise;
    return applyFilterAndPage(baseList);
  },

  // Helper method to apply client-side filters
  applyClientSideFilters(properties: Property[], filters?: {
    search?: string;
    type?: string;
    status?: string;
    location?: string;
    bedrooms?: string;
    completion?: string;
    minPrice?: number;
    maxPrice?: number;
    featured?: boolean;
    sortBy?: string;
    order?: 'asc' | 'desc';
  }): Property[] {
    let filtered = [...properties];

    // Apply type filter (only if specified and not 'all')
    if (filters?.type && filters.type !== 'all' && filters.type !== undefined) {
      filtered = filtered.filter(p => p.type === filters.type);
    }

    // Apply status filter (only if specified and not 'all')
    if (filters?.status && filters.status !== 'all' && filters.status !== undefined) {
      filtered = filtered.filter(p => p.status === filters.status);
    }

    // Apply featured filter
    if (filters?.featured !== undefined) {
      filtered = filtered.filter(p => p.featured === filters.featured);
    }

    // Apply price filters (only if specified)
    if (filters?.minPrice !== undefined && filters.minPrice > 0) {
      filtered = filtered.filter(p => {
        const price = typeof p.price === 'number' ? p.price : parseFloat(String(p.price).replace(/[^0-9.]/g, '')) || 0;
        return price >= filters.minPrice!;
      });
    }
    if (filters?.maxPrice !== undefined && filters.maxPrice < 500000000) {
      filtered = filtered.filter(p => {
        const price = typeof p.price === 'number' ? p.price : parseFloat(String(p.price).replace(/[^0-9.]/g, '')) || 0;
        return price <= filters.maxPrice!;
      });
    }

    // Apply search filter
    if (filters?.search) {
      const searchLower = filters.search.toLowerCase().trim();
      const searchTerms = searchLower.split(/\s+/).filter(term => term.length > 0);

      filtered = filtered.filter(p => {
        // Search in multiple fields
        const searchableText = [
          p.title,
          p.location,
          p.description,
          p.type,
          p.status,
          p.amenities?.join(' '),
          p.features?.join(' ')
        ].join(' ').toLowerCase();

        // All search terms must be present (AND logic)
        return searchTerms.every(term => searchableText.includes(term));
      });
    }

    // Apply location filter
    if (filters?.location && filters.location !== 'all') {
      const locationLower = filters.location.toLowerCase();
      filtered = filtered.filter(p =>
        p.location?.toLowerCase().includes(locationLower)
      );
    }

    // Apply bedrooms filter
    if (filters?.bedrooms && filters.bedrooms !== 'all') {
      filtered = filtered.filter(p => p.bedrooms === parseInt(filters.bedrooms!));
    }

    // Apply completion filter
    if (filters?.completion && filters.completion !== 'all') {
      filtered = filtered.filter(p =>
        (p.projectStage || p.completion || '').toLowerCase() === filters.completion!.toLowerCase()
      );
    }

    // Apply sorting
    if (filters?.sortBy) {
      const sortOrder = filters.order === 'desc' ? 'desc' : 'asc';
      filtered.sort((a, b) => {
        let aValue: any;
        let bValue: any;

        if (filters.sortBy === 'price') {
          aValue = typeof a.price === 'number' ? a.price : parseFloat(String(a.price).replace(/[^0-9.]/g, '')) || 0;
          bValue = typeof b.price === 'number' ? b.price : parseFloat(String(b.price).replace(/[^0-9.]/g, '')) || 0;
        } else if (filters.sortBy === 'createdAt') {
          aValue = a.createdAt ? (a.createdAt instanceof Date ? a.createdAt.getTime() : new Date(a.createdAt).getTime()) : 0;
          bValue = b.createdAt ? (b.createdAt instanceof Date ? b.createdAt.getTime() : new Date(b.createdAt).getTime()) : 0;
        } else {
          aValue = (a as any)[filters.sortBy] || '';
          bValue = (b as any)[filters.sortBy] || '';
        }

        if (aValue < bValue) return sortOrder === 'asc' ? -1 : 1;
        if (aValue > bValue) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      });
    } else {
      // Default sort by createdAt descending
      filtered.sort((a, b) => {
        const aDate = a.createdAt ? (a.createdAt instanceof Date ? a.createdAt.getTime() : new Date(a.createdAt).getTime()) : 0;
        const bDate = b.createdAt ? (b.createdAt instanceof Date ? b.createdAt.getTime() : new Date(b.createdAt).getTime()) : 0;
        return bDate - aDate;
      });
    }

    return filtered;
  },

  // Get single property
  async getById(id: string): Promise<Property | null> {
    try {
      const docRef = doc(db, COLLECTION_NAME, id);
      const docSnap = await withTimeout(getDoc(docRef));

      if (docSnap.exists()) {
        const data = docSnap.data();
        const property = normalizePropertyRecord({
          id: docSnap.id,
          ...data,
          createdAt: data.createdAt?.toDate(),
          updatedAt: data.updatedAt?.toDate(),
        });

        return property;
      }
      return null;
    } catch (error) {
      console.error('Error fetching property via SDK, trying REST fallback:', error);
      return await fetchPropertyRestById(id);
    }
  },

  // Resolve a property by readable slug OR legacy document ID without downloading the full 1.16MB collection
  async getBySlugOrId(slugOrId: string): Promise<{ property: Property | null; matchedById: boolean }> {
    const clean = decodeURIComponent(slugOrId).trim();
    if (!clean) return { property: null, matchedById: false };

    const findInList = (list: Property[]) => {
      const bySlug = list.find((p) => p.slug === clean);
      if (bySlug) return { property: bySlug, matchedById: false };
      const byId = list.find((p) => p.id === clean);
      if (byId) return { property: byId, matchedById: true };
      return null;
    };

    if (allPropertiesCache && allPropertiesCache.expiresAt > Date.now()) {
      const cachedHit = findInList(allPropertiesCache.data);
      if (cachedHit) return cachedHit;
    }

    // 1. Fast single-slug lookup (~14 KB, < 1s)
    if (clean.includes('-')) {
      try {
        const directBySlug = await fetchPropertyRestBySlug(clean);
        if (directBySlug) {
          return {
            property: { ...directBySlug, slug: directBySlug.slug || clean },
            matchedById: false,
          };
        }
      } catch {
        // Continue to lightweight index fallback
      }
    } else if (/^[a-zA-Z0-9_-]{15,}$/.test(clean)) {
      // 2. Legacy random-ID lookup: fetch single document directly (~14 KB)
      try {
        const directById = await this.getById(clean);
        if (directById) {
          return {
            property: { ...directById, slug: directById.slug || buildPropertyBaseSlug(directById) },
            matchedById: true,
          };
        }
      } catch {
        // Continue to lightweight index fallback
      }
    }

    // 3. Lightweight 5-field slug index lookup (~94 KB vs 1.16 MB), then fetch single full doc by ID
    try {
      const indexList = await fetchSlugIndexRest();
      const indexHit = findInList(indexList);
      if (indexHit?.property?.id) {
        const fullDoc = await this.getById(indexHit.property.id);
        if (fullDoc) {
          return {
            property: { ...fullDoc, slug: indexHit.property.slug },
            matchedById: indexHit.matchedById,
          };
        }
      }
    } catch {
      // Fall back to full collection lookup
    }

    const all = await this.getAll();
    const hit = findInList(all);
    if (hit) return hit;

    const direct = await this.getById(clean);
    if (direct) {
      return {
        property: { ...direct, slug: direct.slug || buildPropertyBaseSlug(direct) },
        matchedById: true,
      };
    }

    return { property: null, matchedById: false };
  },

  // Create property
  async create(property: Omit<Property, 'id' | 'createdAt' | 'updatedAt'>) {
    try {
      // Ensure images array is properly set
      const imagesArray = property.images && property.images.length > 0
        ? property.images
        : property.image
          ? [property.image]
          : [];

      const cleanedTitle = normalizePropertyTitle(property.title);
      const cleanedDescription = normalizePropertyDescription(property.description);
      const baseSlug = buildPropertyBaseSlug({
        slug: property.slug,
        title: cleanedTitle,
        location: property.location,
      });

      // Ensure unique slug on create
      let uniqueSlug = baseSlug;
      try {
        const existing = await this.getAll();
        const taken = new Set(existing.map((p) => p.slug).filter(Boolean));
        if (taken.has(uniqueSlug)) {
          let n = 2;
          while (taken.has(`${baseSlug}-${n}`)) n++;
          uniqueSlug = `${baseSlug}-${n}`;
        }
      } catch {
        // Fallback to baseSlug if uniqueness check fails
      }

      const propertyData = {
        ...property,
        title: cleanedTitle,
        description: cleanedDescription,
        slug: uniqueSlug,
        images: imagesArray, // Store images array
        image: imagesArray[0] || "", // Store first image as main image for backward compatibility
        seo: {
          searchEngineIndexing: property.seo?.searchEngineIndexing ?? 'index',
        },
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      };
      allPropertiesCache = null;
      slugIndexCache = null;

      if (import.meta.env.DEV) {
        console.log('Creating property with data:', propertyData);
        if (imagesArray.length > 0) {
          console.log('Property images (Cloudinary URLs):', imagesArray);
        }
      }

      const docRef = await addDoc(collection(db, COLLECTION_NAME), propertyData);
      const createdProperty = { id: docRef.id, ...propertyData };

      if (import.meta.env.DEV) {
        console.log('Property created successfully with ID:', docRef.id);
        console.log('Images stored:', createdProperty.images);
      }

      return createdProperty;
    } catch (error: any) {
      console.error('Error creating property:', error);
      if (error.code === 'permission-denied') {
        throw new Error('Permission denied. Please check Firestore security rules.');
      } else if (error.code === 'unavailable') {
        throw new Error('Firestore is unavailable. Please check your internet connection.');
      }
      throw error;
    }
  },

  // Update property
  async update(id: string, updates: Partial<Property>) {
    try {
      // Verify authentication before attempting update
      const { auth } = await import('@/lib/firebase');
      if (!auth.currentUser) {
        if (import.meta.env.DEV) {
          console.error('❌ No authenticated user found');
        }
        throw new Error('You must be logged in to update properties. Please log in again.');
      }

      // Don't log user email for security - only log in development
      if (import.meta.env.DEV) {
        console.log('✅ User authenticated:', {
          uid: auth.currentUser.uid,
          // Don't log email even in dev for security
        });
      }

      const docRef = doc(db, COLLECTION_NAME, id);

      // Prepare update data - remove Date objects and id field, convert to Firestore-compatible format
      const updateData: any = {
        ...updates,
        updatedAt: Timestamp.now(),
      };

      if (typeof updateData.title === 'string') {
        updateData.title = normalizePropertyTitle(updateData.title);
      }
      if (typeof updateData.description === 'string') {
        updateData.description = normalizePropertyDescription(updateData.description);
      }

      // Remove fields that shouldn't be updated
      delete updateData.id;
      delete updateData.createdAt; // Don't update createdAt

      // Ensure images is always an array
      if (updateData.images && !Array.isArray(updateData.images)) {
        updateData.images = [updateData.images];
      }

      // Convert any Date objects to Timestamps (if any exist)
      Object.keys(updateData).forEach(key => {
        if (updateData[key] instanceof Date) {
          updateData[key] = Timestamp.fromDate(updateData[key]);
        }
      });

      if (import.meta.env.DEV) {
        console.log('🔄 Attempting Firestore update:', {
          id,
          hasAuth: !!auth.currentUser,
          updateFields: Object.keys(updateData),
        });
      }

      await updateDoc(docRef, updateData);
      allPropertiesCache = null;
      slugIndexCache = null;
      slugIndexCache = null;

      // Silent success (only log errors)

      return await this.getById(id);
    } catch (error: any) {
      // Log errors (but don't expose sensitive details)
      console.error('❌ Error updating property:', {
        id,
        errorCode: error?.code,
        errorMessage: error?.message,
        // Don't log full error or updateData for security
      });

      // Provide more specific error messages
      if (error.code === 'permission-denied') {
        throw new Error('Permission denied. Please check Firestore security rules. You may need to log in again.');
      } else if (error.code === 'not-found') {
        throw new Error('Property not found. It may have been deleted.');
      } else if (error.code === 'unavailable') {
        throw new Error('Firestore is temporarily unavailable. Please try again.');
      } else if (error.code === 'unauthenticated') {
        throw new Error('You must be logged in to update properties. Please log in again.');
      } else if (error.code === 'failed-precondition') {
        throw new Error('Update failed. The property may have been modified by another user.');
      }

      // For unknown errors, include the error code if available
      const errorMessage = error?.message || 'Failed to update property';
      throw new Error(`${errorMessage}${error?.code ? ` (${error.code})` : ''}`);
    }
  },

  // Delete property
  async delete(id: string) {
    try {
      const docRef = doc(db, COLLECTION_NAME, id);
      await deleteDoc(docRef);
      allPropertiesCache = null;
      slugIndexCache = null;
      slugIndexCache = null;
    } catch (error) {
      console.error('Error deleting property:', error);
      throw error;
    }
  },

  // Get statistics
  async getStats() {
    try {
      const allProperties = await this.getAll();
      const sales = allProperties.filter(p => p.status === 'For Sale' || p.status === 'for-sale').length;
      const rentals = allProperties.filter(p => p.status === 'For Rent' || p.status === 'for-rent').length;

      return {
        total: allProperties.length,
        sales,
        rentals,
      };
    } catch (error) {
      console.error('Error fetching stats:', error);
      throw error;
    }
  },

  // Get similar properties based on current property
  async getSimilarProperties(currentProperty: Property, limit: number = 4): Promise<Property[]> {
    try {
      const allProperties = await this.getAll();

      // Filter out the current property
      const otherProperties = allProperties.filter(p => p.id !== currentProperty.id);

      // Calculate similarity score for each property
      const scoredProperties = otherProperties.map(property => {
        let score = 0;

        // Same type (high weight)
        if (property.type === currentProperty.type) {
          score += 30;
        }

        // Same status (medium weight)
        const normalizeStatus = (s: string) => s?.toLowerCase().replace(/\s+/g, '-') || '';
        if (normalizeStatus(property.status) === normalizeStatus(currentProperty.status)) {
          score += 20;
        }

        // Same location (medium weight)
        if (property.location && currentProperty.location &&
            property.location.toLowerCase().includes(currentProperty.location.toLowerCase().split(',')[0])) {
          score += 25;
        }

        // Similar bedrooms (low weight)
        if (property.bedrooms && currentProperty.bedrooms) {
          const bedDiff = Math.abs(property.bedrooms - currentProperty.bedrooms);
          if (bedDiff === 0) score += 15;
          else if (bedDiff === 1) score += 10;
          else if (bedDiff === 2) score += 5;
        }

        // Similar price range (low weight)
        const currentPrice = typeof currentProperty.price === 'number' 
          ? currentProperty.price 
          : parseFloat(String(currentProperty.price).replace(/[^0-9.]/g, '')) || 0;
        const propertyPrice = typeof property.price === 'number' 
          ? property.price 
          : parseFloat(String(property.price).replace(/[^0-9.]/g, '')) || 0;
        
        if (currentPrice > 0 && propertyPrice > 0) {
          const priceRatio = propertyPrice / currentPrice;
          if (priceRatio >= 0.8 && priceRatio <= 1.2) score += 10;
          else if (priceRatio >= 0.6 && priceRatio <= 1.4) score += 5;
        }

        return { property, score };
      });

      // Sort by similarity score and return top results
      scoredProperties.sort((a, b) => b.score - a.score);
      
      return scoredProperties.slice(0, limit).map(item => item.property);
    } catch (error) {
      console.error('Error fetching similar properties:', error);
      return [];
    }
  },
};

