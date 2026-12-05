import { createRoute } from "@hono/zod-openapi"
import {
  ErrorResponseSchema,
  SearchQuerySchema,
  SearchResponseSchema,
} from "@workspace/schema"
import { requireAuth, userCollection } from "../core/auth.js"
import { getAdminDb } from "../core/firebase.js"
import { searchDrive } from "../core/search.js"
import { toFileRecord, toFolder } from "../core/serializers.js"
import type { ApiApp } from "./me.js"

const searchRoute = createRoute({
  method: "get",
  path: "/v1/search",
  tags: ["Drive"],
  security: [{ BearerAuth: [] }],
  middleware: [requireAuth] as const,
  request: { query: SearchQuerySchema },
  responses: {
    200: {
      description:
        "The user's folders and files whose names match, outside Trash",
      content: { "application/json": { schema: SearchResponseSchema } },
    },
    400: {
      description: "Invalid search query",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
})

export function registerSearchRoutes(app: ApiApp): void {
  app.openapi(searchRoute, async (c) => {
    // From the verified token, so only this user's records are ever read.
    const uid = c.get("uid")
    const db = getAdminDb()
    const [foldersSnap, filesSnap] = await Promise.all([
      userCollection(db, uid, "folders").get(),
      userCollection(db, uid, "files").get(),
    ])
    return c.json(
      searchDrive(
        foldersSnap.docs.map((d) => toFolder(d.id, d.data())),
        filesSnap.docs.map((d) => toFileRecord(d.id, d.data())),
        c.req.valid("query")
      ),
      200
    )
  })
}
