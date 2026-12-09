import type {
  PublicNewsEvidenceResult,
  PublicWebPageResult,
  PublicWebSearchResult,
  ResearchNewsDependencies,
  ResearchWebReadDependencies,
  ResearchWebSearchDependencies,
} from "../../services/external-evidence-search.js";

export interface ResearchCapabilityContract {
  newsSearch: (this: void, input: { query: string; days?: number; limit?: number; userId?: string | null }, dependencies?: ResearchNewsDependencies) => Promise<PublicNewsEvidenceResult>;
  webSearch: (this: void, input: { query: string; limit?: number; userId?: string | null }, dependencies?: ResearchWebSearchDependencies) => Promise<PublicWebSearchResult>;
  webRead: (this: void, input: { url: string; maxCharacters?: number; userId?: string | null }, dependencies?: ResearchWebReadDependencies) => Promise<PublicWebPageResult>;
}
