import { withBust } from "@/lib/withBust";
import { NextRequest, NextResponse } from "next/server";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import crypto from "crypto";
import { requireStaff } from "@/lib/guard";

export const runtime = "nodejs";

const ALLOWED: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
};

// Vercel request bodies are capped at ~4.5MB. Bigger files (videos) must go
// straight from the browser to Cloudinary via /api/media/sign.
const SERVERLESS_MAX = 4 * 1024 * 1024;

async function uploadToCloudinary(file: File, isVideo: boolean) {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME!;
  const key = process.env.CLOUDINARY_API_KEY!;
  const secret = process.env.CLOUDINARY_API_SECRET!;
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = "cricket-club";
  const signature = crypto
    .createHash("sha1")
    .update(`folder=${folder}&timestamp=${timestamp}${secret}`)
    .digest("hex");

  const fd = new FormData();
  fd.append("file", file);
  fd.append("api_key", key);
  fd.append("timestamp", String(timestamp));
  fd.append("folder", folder);
  fd.append("signature", signature);

  const res = await fetch(
    `https://api.cloudinary.com/v1_1/${cloud}/${isVideo ? "video" : "image"}/upload`,
    { method: "POST", body: fd }
  );
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.secure_url) {
    throw new Error(data?.error?.message || "Cloudinary rejected the upload.");
  }
  return data.secure_url as string;
}

async function _POST(req: NextRequest) {
  try {
    const guard = requireStaff();
    if ("error" in guard) return guard.error;

    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "No file received." }, { status: 400 });

    const ext = ALLOWED[file.type];
    if (!ext) return NextResponse.json({ error: "Unsupported file type." }, { status: 400 });
    if (file.size > 200 * 1024 * 1024) return NextResponse.json({ error: "File is too large (200MB max)." }, { status: 400 });

    const type = file.type.startsWith("video/") ? "video" : "image";
    const hasCloudinary = !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);

    // Production / Cloudinary configured: store there, never on disk.
    if (hasCloudinary) {
      if (process.env.VERCEL && file.size > SERVERLESS_MAX) {
        return NextResponse.json({ error: "File is too big to upload this way. Use the Gallery page for large photos and videos." }, { status: 413 });
      }
      const url = await uploadToCloudinary(file, type === "video");
      return NextResponse.json({ url, type });
    }

    if (process.env.VERCEL) {
      return NextResponse.json({ error: "Photo storage isn't set up. Add CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET in Vercel → Settings → Environment Variables, then redeploy." }, { status: 503 });
    }

    // Local development fallback.
    const dir = path.join(process.cwd(), "public", "uploads");
    await mkdir(dir, { recursive: true });
    const name = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`;
    await writeFile(path.join(dir, name), new Uint8Array(await file.arrayBuffer()));
    return NextResponse.json({ url: `/uploads/${name}`, type });
  } catch (e: any) {
    console.error("upload-local failed:", e);
    return NextResponse.json({ error: e?.message || "Upload failed on the server." }, { status: 500 });
  }
}

export const POST = withBust(_POST);
