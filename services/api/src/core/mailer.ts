import nodemailer, { type Transporter } from "nodemailer"
import { getEnv } from "./env.js"

export interface ShareEmailInput {
  to: string
  fileName: string
  sharePath: string
  hasPin: boolean
  expiresAt: string | null
}

let cachedTransporter: Transporter | null | undefined

function getTransporter(): Transporter | null {
  if (cachedTransporter !== undefined) return cachedTransporter
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    cachedTransporter = null
    return null
  }
  const env = getEnv()
  cachedTransporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  })
  return cachedTransporter
}

/**
 * Best-effort email notification when sharing with a specific recipient.
 * Skips silently when SMTP credentials are not configured.
 */
export async function sendShareNotificationEmail(
  input: ShareEmailInput
): Promise<boolean> {
  const transporter = getTransporter()
  if (!transporter) return false

  const env = getEnv()
  const baseUrl = env.APP_BASE_URL.replace(/\/+$/, "")
  const shareUrl = `${baseUrl}${input.sharePath}`
  const from = env.SMTP_FROM || env.SMTP_USER

  const lines = [
    `You have been granted access to "${input.fileName}" on Glashus.`,
    "",
    `Open file: ${shareUrl}`,
  ]
  if (input.hasPin) {
    lines.push("This link requires a PIN — ask the sender for the PIN.")
  }
  if (input.expiresAt) {
    lines.push(`Expires: ${new Date(input.expiresAt).toUTCString()}`)
  }

  await transporter.sendMail({
    from,
    to: input.to,
    subject: `Glashus: "${input.fileName}" was shared with you`,
    text: lines.join("\n"),
  })
  return true
}
