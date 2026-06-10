import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/generate-image")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let body: {
          prompt: string;
          negative_prompt?: string | null;
          style?: string;
          width?: number;
          height?: number;
          quality?: "hd" | "fhd" | "2k" | "4k";
          seed?: number | null;
        };
        try {
          body = await request.json();
        } catch {
          return jsonError("Invalid JSON body", 400);
        }

        if (!body.prompt || !body.prompt.trim()) {
          return jsonError("Prompt is required", 400);
        }

        const { width, height } = dimsFromBody(body.width ?? 1024, body.height ?? 1024);
        const fullPrompt = [
          stylePrefix(body.style),
          body.prompt,
          body.negative_prompt ? `Avoid: ${body.negative_prompt}` : "",
          qualityHint(body.quality),
        ]
          .filter(Boolean)
          .join(". ");

        const geminiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;

        // 1) Try Gemini first if a key is configured.
        if (geminiKey) {
          try {
            const result = await generateWithGemini(fullPrompt, geminiKey);
            if (result) {
              return new Response(
                JSON.stringify({ b64_json: result.b64, mimeType: result.mimeType }),
                { headers: { "content-type": "application/json" } },
              );
            }
            // No image returned -> fall through to Pollinations.
          } catch (err: any) {
            // 429 / quota / any failure -> fall back to Pollinations.
            console.error("Gemini generation failed, falling back to Pollinations:", err?.message ?? err);
          }
        }

        // 2) Pollinations fallback (no API key required).
        try {
          const result = await generateWithPollinations(fullPrompt, width, height, body.seed);
          return new Response(
            JSON.stringify({ b64_json: result.b64, mimeType: result.mimeType }),
            { headers: { "content-type": "application/json" } },
          );
        } catch (err: any) {
          return jsonError(
            `Image generation failed: ${err?.message ?? String(err)}`,
            502,
          );
        }
      },
    },
  },
});

function jsonError(error: string, status: number) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function generateWithGemini(
  prompt: string,
  apiKey: string,
): Promise<{ b64: string; mimeType: string } | null> {
  const url =
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=" +
    encodeURIComponent(apiKey);

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ["IMAGE"] },
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Gemini error (${res.status}): ${text}`);
  }

  const json: any = await res.json();
  const parts = json?.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const inline = part?.inlineData ?? part?.inline_data;
    if (inline?.data) {
      return { b64: inline.data, mimeType: inline.mimeType || inline.mime_type || "image/png" };
    }
  }
  return null;
}

async function generateWithPollinations(
  prompt: string,
  width: number,
  height: number,
  seed?: number | null,
): Promise<{ b64: string; mimeType: string }> {
  const seedVal =
    seed != null && Number.isFinite(seed)
      ? Math.floor(seed)
      : Math.floor(Math.random() * 1_000_000);
  const url =
    `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}` +
    `?width=${width}&height=${height}&seed=${seedVal}&nologo=true&model=flux`;

  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Pollinations error (${res.status}): ${text}`);
  }

  const mimeType = res.headers.get("content-type") || "image/jpeg";
  const buf = new Uint8Array(await res.arrayBuffer());
  const b64 = bytesToBase64(buf);
  return { b64, mimeType };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  // btoa is available in the Worker/edge runtime.
  return btoa(binary);
}

function stylePrefix(style?: string) {
  switch (style) {
    case "anime":
      return "Anime style illustration, vibrant colors, detailed line art";
    case "cinematic":
      return "Cinematic photograph, dramatic lighting, film grain, shallow depth of field";
    case "portrait":
      return "Professional studio portrait, soft lighting, high detail";
    case "fashion":
      return "High-fashion editorial photo, magazine quality, stylish";
    case "product":
      return "Clean product photography on neutral background, soft shadows, marketing quality";
    case "architecture":
      return "Architectural photography, wide angle, perfect perspective, golden hour lighting";
    case "youtube":
      return "Eye-catching YouTube thumbnail, bold composition, vivid colors, high contrast";
    case "realistic":
    default:
      return "Photorealistic, ultra detailed, sharp focus";
  }
}

function dimsFromBody(w: number, h: number): { width: number; height: number } {
  const r = w / h;
  if (r > 1.2) return { width: 1536, height: 1024 };
  if (r < 0.85) return { width: 1024, height: 1536 };
  return { width: 1024, height: 1024 };
}

function qualityHint(q?: string) {
  switch (q) {
    case "4k":
      return "Render in ultra high resolution, 4K quality, extremely detailed";
    case "2k":
      return "Render in high resolution, 2K quality, very detailed";
    case "fhd":
      return "Render in Full HD quality, detailed";
    case "hd":
    default:
      return "Render in HD quality";
  }
}
