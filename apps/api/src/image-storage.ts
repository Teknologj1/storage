import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { ImageAssetRecord } from "./persistence.js";

export interface ImageStorage { save(tenantId: string, mimeType: string, bytes: Buffer): Promise<ImageAssetRecord>; read(asset: ImageAssetRecord): Promise<{ mimeType: string; bytes: Buffer }>; delete(asset: ImageAssetRecord): Promise<void>; }
const EXTENSIONS: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
function objectKey(tenantId: string, assetId: string, mimeType: string): string {
  const tenantKey = createHash("sha256").update(tenantId).digest("hex").slice(0, 24);
  const extension = EXTENSIONS[mimeType];
  if (!extension) throw new Error("unsupported_image_type");
  return `${tenantKey}/${assetId}${extension}`;
}

/** Private Supabase Storage bucket adapter. Keep the service role key server-side only. */
export class SupabaseImageStorage implements ImageStorage {
  private readonly baseUrl: string;
  private readonly bucketUrl: string;
  private readonly headers: Record<string, string>;
  private readonly bucket: string;
  constructor(url: string, serviceRoleKey: string, bucket = "estimate-photos") {
    this.baseUrl = url.replace(/\/$/, "") + "/storage/v1/object";
    this.headers = { apikey: serviceRoleKey, authorization: `Bearer ${serviceRoleKey}` };
    this.bucket = bucket;
    this.bucketUrl = `${this.baseUrl}/${encodeURIComponent(this.bucket)}`;
  }
  private objectUrl(key: string): string {
    return `${this.baseUrl}/${encodeURIComponent(this.bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;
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
    const response = await fetch(this.bucketUrl, {
      method: "DELETE",
      headers: { ...this.headers, "content-type": "application/json" },
      body: JSON.stringify({ prefixes: [asset.storagePath] }),
    });
    if (!response.ok && response.status !== 404) throw new Error(`supabase_storage_delete_failed_${response.status}`);
  }
}

export class LocalImageStorage implements ImageStorage {
  private readonly root: string;
  constructor(root = resolve(process.cwd(), "../../data/uploads")) { this.root = resolve(root); }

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
