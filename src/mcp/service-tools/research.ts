import { researchReadCapability } from "../../services/external-evidence-search.js";
import { parseAttachmentWithMineru, isMineruAvailable } from "../../services/mineru-parse.js";
import { readAttachmentBytes } from "../../services/file-retention.js";
import type { ServiceToolContext } from "./context.js";
import { audit, stringInput, redactUrlForAudit, clampInteger } from "./common.js";

export async function dispatchResearch(name: string, input: Record<string, unknown> | undefined, context: ServiceToolContext): Promise<unknown> {
  switch (name) {
    case "file.parse": {
      const attachmentId = stringInput(input?.attachment_id);
      if (!attachmentId) throw new Error("attachment_id is required");
      const language = stringInput(input?.language) || "ch";
      if (!isMineruAvailable()) {
        throw new Error("file.parse 不可用:MINERU_API_TOKEN 未配置。请让用户通过其他方式提供文件内容,或联系运营配置 MinerU。");
      }
      const { bytes, record } = await readAttachmentBytes({
        attachmentId,
        userId: context.userId,
        projectId: context.projectId,
        instanceId: context.instanceId,
      });
      const result = await parseAttachmentWithMineru({
        attachmentId,
        userId: context.userId,
        instanceId: context.instanceId,
        fileName: record.fileName || `${attachmentId}.pdf`,
        bytes,
        language,
      });
      await audit(context, {
        operation: "file.parse",
        resourceType: "attachment",
        resourceId: attachmentId,
        requestBody: { attachmentId, language, fileName: record.fileName },
        resultSummary: `chars=${result.markdown.length}; taskId=${result.taskId}`,
      });
      return {
        ok: true,
        userId: context.userId,
        instanceId: context.instanceId,
        attachmentId,
        fileName: record.fileName,
        markdown: result.markdown,
        taskId: result.taskId,
      };
    }
    case "research.news_search": {
      const query = stringInput(input?.query);
      if (!query) throw new Error("query is required");
      const days = clampInteger(input?.days, 1, 90, 14);
      const limit = clampInteger(input?.limit, 1, 10, 8);
      const result = await researchReadCapability.newsSearch({ query, days, limit, userId: context.userId });
      await audit(context, {
        operation: "research.news_search",
        resourceType: "external_evidence",
        requestBody: { query, days, limit },
        resultSummary: `count=${result.items.length}; warnings=${result.source.warnings.length}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, result };
    }
    case "research.web_search": {
      const query = stringInput(input?.query);
      if (!query) throw new Error("query is required");
      const limit = clampInteger(input?.limit, 1, 10, 8);
      const result = await researchReadCapability.webSearch({ query, limit, userId: context.userId });
      await audit(context, {
        operation: "research.web_search",
        resourceType: "external_evidence",
        requestBody: { query, limit },
        resultSummary: `provider=${result.source.provider}; count=${result.items.length}; warnings=${result.source.warnings.length}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, result };
    }
    case "research.web_read": {
      const url = stringInput(input?.url);
      if (!url) throw new Error("url is required");
      const maxCharacters = clampInteger(input?.maxCharacters, 2_000, 50_000, 20_000);
      const result = await researchReadCapability.webRead({ url, maxCharacters, userId: context.userId });
      await audit(context, {
        operation: "research.web_read",
        resourceType: "external_evidence",
        resourceId: redactUrlForAudit(result.page?.url || result.requestedUrl),
        requestBody: { url: redactUrlForAudit(url), maxCharacters },
        resultSummary: result.page
          ? `contentType=${result.page.contentType}; characters=${result.page.text.length}; warnings=${result.source.warnings.length}`
          : `page_unavailable; warnings=${result.source.warnings.length}`,
      });
      return { ok: true, userId: context.userId, instanceId: context.instanceId, result };
    }
    default:
      throw new Error(`Unknown service tool: ${name}`);
  }
}
