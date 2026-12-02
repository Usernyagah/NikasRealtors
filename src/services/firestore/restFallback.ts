import { FIREBASE_CONFIG } from '@/config/constants';

export const SDK_TIMEOUT_MS = 4500;

export const decodeRestValue = (value: any): any => {
  if (!value || typeof value !== 'object') return value;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('timestampValue' in value) return new Date(value.timestampValue);
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeRestValue);
  if ('mapValue' in value) return decodeRestFields(value.mapValue.fields || {});
  return value;
};

export const decodeRestFields = (fields: Record<string, any> = {}): Record<string, any> =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decodeRestValue(v)]));

const getFirebaseCreds = () => ({
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || FIREBASE_CONFIG.projectId,
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || FIREBASE_CONFIG.apiKey,
});

export const withTimeout = <T>(promise: Promise<T>, ms = SDK_TIMEOUT_MS): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Firestore request timed out after ${ms}ms`)), ms)
    ),
  ]);

export const fetchRestDocById = async (
  collectionName: string,
  id: string
): Promise<Record<string, any> | null> => {
  const { projectId, apiKey } = getFirebaseCreds();
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Firestore REST getById(${collectionName}) failed with HTTP ${response.status}`);
  }
  const docData = await response.json();
  if (!docData.fields) return null;
  return { id, ...decodeRestFields(docData.fields) };
};

export const fetchRestCollection = async (
  collectionName: string,
  structuredQuery?: Record<string, any>
): Promise<Array<Record<string, any>>> => {
  const { projectId, apiKey } = getFirebaseCreds();
  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:runQuery?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: structuredQuery || {
        from: [{ collectionId: collectionName }],
        limit: 1000,
      },
    }),
  });
  if (!response.ok) {
    throw new Error(`Firestore REST runQuery(${collectionName}) failed with HTTP ${response.status}`);
  }
  const rows = await response.json();
  return (rows || [])
    .filter((r: any) => r.document)
    .map((r: any) => {
      const id = r.document.name?.split('/').pop();
      return { id, ...decodeRestFields(r.document.fields || {}) };
    });
};
