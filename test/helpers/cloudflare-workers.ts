// Stand-in for workerd's `cloudflare:workers` module in Node tests. The OAuth provider only uses
// WorkerEntrypoint to tell handler classes from handler objects; this repo passes objects.
export class WorkerEntrypoint {}
export class WorkflowEntrypoint {}
