import { SignedOutError } from "../shared/reader.ts";
import {
  type CreateSourceRequest,
  type Source,
  sourceResponseSchema,
  sourcesResponseSchema,
  type UpdateSourceRequest,
} from "../shared/sources.ts";

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface SourcesClient {
  listSources(): Promise<Source[]>;
  createSource(request: CreateSourceRequest): Promise<Source>;
  updateSource(id: number, request: UpdateSourceRequest): Promise<Source>;
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data: unknown = await res.json();
    if (
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof data.error === "string"
    ) {
      return data.error;
    }
  } catch {
    // Non-JSON error response: fall back to status text/default.
  }
  return fallback;
}

/** Source management client over /api/sources (src/server/sources.ts). */
export function createHttpSourcesClient(
  fetchFn: FetchFn = (url, init) => fetch(url, init),
): SourcesClient {
  return {
    async listSources() {
      const res = await fetchFn("/api/sources");
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok)
        throw new Error(await errorMessage(res, `GET /api/sources failed: ${res.status}`));
      return sourcesResponseSchema.parse(await res.json()).sources;
    },
    async createSource(request) {
      const res = await fetchFn("/api/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) {
        throw new Error(await errorMessage(res, `POST /api/sources failed: ${res.status}`));
      }
      return sourceResponseSchema.parse(await res.json()).source;
    },
    async updateSource(id, request) {
      const res = await fetchFn(`/api/sources/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      if (res.status === 401) throw new SignedOutError();
      if (!res.ok) {
        throw new Error(await errorMessage(res, `PATCH /api/sources/${id} failed: ${res.status}`));
      }
      return sourceResponseSchema.parse(await res.json()).source;
    },
  };
}
