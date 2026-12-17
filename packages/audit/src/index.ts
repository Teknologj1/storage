export type AuditEventType =
  | "estimate.requested" | "photos.accepted" | "vision.completed"
  | "inventory.reviewed" | "recommendation.generated" | "estimate.failed"
  | "quote.requested" | "quote.updated" | "quote.deleted" | "estimate.unit_changed";

export interface AuditEvent {
  eventId: string; estimateId: string; tenantId: string;
  type: AuditEventType; occurredAt: string;
  actor: "system" | "customer" | "operator";
  payload: Record<string, unknown>;
}
export interface AuditRepository {
  append(event: AuditEvent): Promise<void>;
  listByEstimate(estimateId: string): Promise<AuditEvent[]>;
}
/** In-memory local adapter; production requires durable append-only storage. */
export class MemoryAuditRepository implements AuditRepository {
  private readonly events: AuditEvent[] = [];
  async append(event: AuditEvent): Promise<void> { this.events.push(structuredClone(event)); }
  async listByEstimate(estimateId: string): Promise<AuditEvent[]> {
    return this.events.filter((event) => event.estimateId === estimateId).map((event) => structuredClone(event));
  }
}