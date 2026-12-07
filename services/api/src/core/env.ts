import { z } from "@workspace/schema"

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  GCP_PROJECT_ID: z.string().min(1),
  GCS_QUARANTINE_BUCKET: z.string().min(1),
  GCS_CLEAN_BUCKET: z.string().min(1),
  KMS_KEY_NAME: z.string().min(1),
  // Without it, Office files fall back to the text preview.
  PREVIEW_SERVICE_URL: z.string().url().optional(),
  GCS_SIGNER_EMAIL: z.string().email().optional(),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  APP_BASE_URL: z.string().url().default("https://glashus.vercel.app"),
  SMTP_HOST: z.string().default("smtp.gmail.com"),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  VERTEX_GENERATION_MODEL: z.string().regex(/^[a-z0-9.-]+$/).default("gemini-3.5-flash"),
  VERTEX_GENERATION_LOCATION: z.string().regex(/^[a-z0-9-]+$/).default("us"),
})

export type ApiEnv = z.infer<typeof EnvSchema>

let cachedEnv: ApiEnv | null = null

export function getEnv(): ApiEnv {
  if (!cachedEnv) {
    cachedEnv = EnvSchema.parse(process.env)
  }
  return cachedEnv
}
