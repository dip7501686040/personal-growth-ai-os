/**
 * Connects the agent runtime to Cloudflare: chat turns start a Workflow instance, owner decisions wake it,
 * and conversation hints go through that conversation's Durable Object. Called once from src/execution-plane/worker/app.ts.
 *
 * The app's route handlers live in a separate module graph, so the hand-off goes through globalThis
 * (see ../graph/dispatch.ts).
 */
import { exports as workerExports } from "cloudflare:workers";
import { setTurnDispatcher } from "../graph/dispatch";

interface WorkflowInstanceLike {
  sendEvent(e: { type: string; payload: unknown }): Promise<void>;
}
interface WorkflowLike {
  create(o: { id: string; params: unknown }): Promise<unknown>;
  get(id: string): Promise<WorkflowInstanceLike>;
}
interface ChannelNamespace {
  getByName(name: string): { fetch(url: string, init?: RequestInit): Promise<Response> };
}

const exported = workerExports as unknown as { AgentTurnWorkflow: WorkflowLike; ChatChannel: ChannelNamespace };
const turns = () => exported.AgentTurnWorkflow;
const channel = (conversationId: string) => exported.ChatChannel.getByName(conversationId);

export function registerCloudflareDispatcher(): void {
  setTurnDispatcher({
    async start(params) {
      await turns().create({ id: params.runId, params });
    },
    async sendEvent(runId, type, payload) {
      const instance = await turns().get(runId);
      await instance.sendEvent({ type, payload });
    },
    async publish(conversationId, event) {
      await channel(conversationId).fetch("https://chat/publish", { method: "POST", body: JSON.stringify(event) });
    },
    async subscribe(conversationId, signal) {
      return channel(conversationId).fetch("https://chat/subscribe", { signal });
    },
  });
}
