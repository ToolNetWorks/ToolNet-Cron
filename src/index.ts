import { handleRequest } from "./api/router";
import { runScheduler } from "./scheduler";
import type { Env } from "./types";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      runScheduler(env, Date.now()).catch((error: unknown) => {
        console.error(JSON.stringify({
          event: "scheduler_error",
          name: error instanceof Error ? error.name : "unknown",
          message: error instanceof Error ? error.message.slice(0, 300) : "unknown",
        }));
      }),
    );
  },
};
