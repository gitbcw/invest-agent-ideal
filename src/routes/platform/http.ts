import type { FastifyReply, FastifyRequest } from "fastify";
import { logger } from "../../lib/logger.js";

export const safe = (handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        return await handler(request, reply);
      } catch (error) {
        logger.error("Platform API 操作失败:", error);
        return reply.status(500).send({
          ok: false,
          error: error instanceof Error ? error.message : "平台接口操作失败",
        });
      }
    };
