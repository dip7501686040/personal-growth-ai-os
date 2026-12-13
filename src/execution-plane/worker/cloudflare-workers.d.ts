/**
 * The small part of the `cloudflare:workers` module this repo uses. The full runtime types are generated
 * into .cloudflare/types by the cf tooling, but that file redeclares many DOM globals, so it isn't part of
 * the app's tsconfig; this keeps the two Worker files type-checked without it.
 */
declare module "cloudflare:workers" {
  export interface WorkflowEvent<T> {
    payload: T;
    timestamp: Date;
    instanceId: string;
  }
  export interface WorkflowStep {
    do<T>(
      name: string,
      config: { retries?: { limit: number; delay: string | number; backoff?: "constant" | "linear" | "exponential" }; timeout?: string | number },
      callback: () => Promise<T>,
    ): Promise<T>;
    waitForEvent(name: string, options: { type: string; timeout?: string | number }): Promise<unknown>;
  }
  export abstract class WorkflowEntrypoint<E = unknown, P = unknown> {
    protected ctx: unknown;
    protected env: E;
    constructor(ctx: unknown, env: E);
    abstract run(event: Readonly<WorkflowEvent<P>>, step: WorkflowStep): Promise<unknown>;
  }
  export abstract class DurableObject<E = unknown> {
    protected ctx: unknown;
    protected env: E;
    constructor(ctx: unknown, env: E);
    fetch?(request: Request): Response | Promise<Response>;
  }
  /** This Worker's own exports (Workflows, Durable Objects, entrypoints). */
  export const exports: Record<string, unknown>;
  export const env: Record<string, unknown>;
}
