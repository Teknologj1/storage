import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { StartupError } from "./config.js";
import type { ImageAssetRecord } from "./persistence.js";

export interface ImageStorage {
  readonly driver: "supabase" | "local";
  /** Confirms the storage is usable (and creates the private bucket when missing). */
  verify(): Promise<void>;
  save(tenantId: string, mimeType: string, bytes: Buffer): Promise<ImageAssetRecord>;
  read(asset: ImageAssetRecord): Promise<{ mimeType: string; bytes: Buffer }>;
  delete(asset: ImageAssetRecord): Promise<void>;
}
export const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
const EXTENSIONS: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
function objectKey(tenantId: string, assetId: string, mimeType: string): string {
  const tenantKey = createHash("sha256").update(tenantId).digest("hex").slice(0, 24);
  const extension = EXTENSIONS[mimeType];
  if (!extension) throw new Error("unsupported_image_type");
  return `${tenantKey}/${assetId}${extension}`;
}

/** Private Supabase Storage bucket adapter. Keep the secret/service role key server-side only. */
export class SupabaseImageStorage implements ImageStorage {
  readonly driver = "supabase";
  private readonly storageUrl: string;
  private readonly headers: Record<string, string>;
  readonly bucket: string;
  constructor(url: string, serverKey: string, bucket = "estimate-photos", private readonly maxObjectBytes = 4 * 1024 * 1024) {
    let origin: string;
    try { origin = new URL(url).origin; }
    catch { throw new StartupError("supabase_url_invalid", "SUPABASE_URL precisa ser a URL do projeto, por exemplo https://<project-ref>.supabase.co."); }
    this.storageUrl = origin + "/storage/v1";
    // New keys (sb_secret_...) are not JWTs and go only in `apikey`; legacy service_role JWTs also need `Authorization`.
    this.headers = serverKey.startsWith("sb_")
      ? { apikey: serverKey }
      : { apikey: serverKey, authorization: `Bearer ${serverKey}` };
    this.bucket = bucket;
  }
  private objectUrl(key: string): string {
    return `${this.storageUrl}/object/${encodeURIComponent(this.bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }
  async verify(): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${this.storageUrl}/bucket/${encodeURIComponent(this.bucket)}`, { headers: this.headers, signal: AbortSignal.timeout(8_000) });
    } catch {
      throw new StartupError("storage_unreachable", "Não foi possível acessar o Supabase Storage. Confira SUPABASE_URL.");
    }
    if (response.ok) {
      const bucket = await response.json().catch(() => ({})) as { public?: boolean };
      if (bucket.public) throw new StartupError("storage_bucket_public", `O bucket "${this.bucket}" está público. Torne-o privado no Supabase (Storage → bucket → Edit bucket) antes de receber fotos.`);
      return;
    }
    if (response.status === 401 || response.status === 403) {
      throw new StartupError("storage_unauthorized", "O Supabase recusou a chave do servidor. Use a Secret key (sb_secret_...) ou a service_role key em SUPABASE_SECRET_KEY.");
    }
    // Missing bucket: Supabase answers 404 or 400 ("Bucket not found"). Create it as private.
    const created = await fetch(`${this.storageUrl}/bucket`, {
      method: "POST",
      headers: { ...this.headers, "content-type": "application/json" },
      body: JSON.stringify({ id: this.bucket, name: this.bucket, public: false, file_size_limit: this.maxObjectBytes, allowed_mime_types: [...ALLOWED_IMAGE_TYPES] }),
      signal: AbortSignal.timeout(8_000),
    }).catch(() => undefined);
    if (created && (created.ok || created.status === 409)) return;
    throw new StartupError("storage_bucket_unavailable", `O bucket privado "${this.bucket}" não existe e não pôde ser criado (HTTP ${created?.status ?? "sem resposta"}). Crie-o no Supabase Storage ou ajuste SUPABASE_STORAGE_BUCKET.`);
  }
  async save(tenantId: string, mimeType: string, bytes: Buffer): Promise<ImageAssetRecord> {
    const assetId = randomUUID();
    const storagePath = objectKey(tenantId, assetId, mimeType);
    const response = await fetch(this.objectUrl(storagePath), {
      method: "POST", headers: { ...this.headers, "content-type": mimeType, "x-upsert": "false" }, body: new Uint8Array(bytes),
    });
    if (!response.ok) throw new Error(`supabase_storage_upload_failed_${response.status}`);
    return { assetId, tenantId, sha256: createHash("sha256").update(bytes).digest("hex"), mimeType, byteSize: bytes.byteLength, storagePath };
  }
  async read(asset: ImageAssetRecord): Promise<{ mimeType: string; bytes: Buffer }> {
    const response = await fetch(this.objectUrl(asset.storagePath), { headers: this.headers });
    if (!response.ok) throw new Error(`supabase_storage_read_failed_${response.status}`);
    return { mimeType: asset.mimeType, bytes: Buffer.from(await response.arrayBuffer()) };
  }
  async delete(asset: ImageAssetRecord): Promise<void> {
    const response = await fetch(`${this.storageUrl}/object/${encodeURIComponent(this.bucket)}`, {
      method: "DELETE",
      headers: { ...this.headers, "content-type": "application/json" },
      body: JSON.stringify({ prefixes: [asset.storagePath] }),
    });
    if (!response.ok && response.status !== 404) throw new Error(`supabase_storage_delete_failed_${response.status}`);
  }
}

export class LocalImageStorage implements ImageStorage {
  readonly driver = "local";
  private readonly root: string;
  constructor(root = resolve(process.cwd(), "../../data/uploads")) { this.root = resolve(root); }

  async verify(): Promise<void> { await mkdir(this.root, { recursive: true }); }

  async save(tenantId: string, mimeType: string, bytes: Buffer): Promise<ImageAssetRecord> {
    const extension = EXTENSIONS[mimeType];
    if (!extension) throw new Error("unsupported_image_type");
    const tenantKey = createHash("sha256").update(tenantId).digest("hex").slice(0, 24);
    const folder = join(this.root, tenantKey);
    await mkdir(folder, { recursive: true });
    const assetId = randomUUID();
    const storagePath = join(folder, assetId + extension);
    await writeFile(storagePath, bytes, { flag: "wx" });
    return {
      assetId, tenantId, sha256: createHash("sha256").update(bytes).digest("hex"),
      mimeType, byteSize: bytes.byteLength, storagePath,
    };
  }
  async read(asset: ImageAssetRecord): Promise<{ mimeType: string; bytes: Buffer }> {
    const full = resolve(asset.storagePath);
    if (!full.startsWith(this.root + sep)) throw new Error("invalid_storage_path");
    return { mimeType: asset.mimeType, bytes: await readFile(full) };
  }
  async delete(asset: ImageAssetRecord): Promise<void> { await unlink(resolve(asset.storagePath)).catch(() => undefined); }
  static isValidImage(mimeType: string, bytes: Buffer): boolean {
    if (mimeType === "image/jpeg") return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (mimeType === "image/png") return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (mimeType === "image/webp") return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    return false;
  }
}
