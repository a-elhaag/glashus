# Eventarc scanner: temporary download delivery

Issue #29 implementation work. Do not create the trigger until the initial
scanner tests pass; verify the integrated flow with fresh uploads in dev.

## Platform prerequisites (dev only)

- Private, distinct `GCS_DELIVERY_BUCKET` in the same region as Cloud Run.
- Uniform bucket-level access, public access prevention, no object versioning,
  no soft-delete retention, and no retention locks for this ephemeral bucket.
- Only the API service identity can create and sign delivery objects; the cleanup
  service identity can read metadata and delete them. Do not grant general user access.
- CORS restricted to the existing web origins, with GET/HEAD support for previews.
- Deploy the `delivery-cleanup` mode of the jobs executable as a private,
  request-billed Cloud Run service (minimum instances zero). Create a Cloud Tasks
  queue in the same region. The API enqueues an OIDC-authenticated POST for each
  delivery object's five-minute deletion deadline, before issuing a signed URL.
  No Cloud Scheduler or recurring cleanup job is needed. Grant only the queue
  identity invocation authority and configure retries and failure monitoring.
  A one-day lifecycle deletion rule is the backstop for lost/failed tasks.
- API variables: `GCS_DELIVERY_BUCKET`, `DELIVERY_TASKS_LOCATION`,
  `DELIVERY_TASKS_QUEUE`, `DELIVERY_CLEANUP_URL`, `DELIVERY_TASKS_INVOKER_EMAIL`.
  Cleanup service variables: `GCP_PROJECT_ID`, `GCS_DELIVERY_BUCKET`,
  `GCS_CLEAN_BUCKET`, `GCS_QUARANTINE_BUCKET`; command argument `delivery-cleanup`.
- API identity needs permission to enqueue tasks on that queue and use the
  dedicated OIDC service account. The cleanup identity only needs delivery-object
  get/delete, not bucket listing or canonical storage access.
- Configure scanner Cloud Run with authenticated Eventarc invocation for
  `google.cloud.storage.object.v1.finalized` from the existing quarantine bucket.
  Prepare the definition but do not create the trigger before the initial scanner tests pass.

## Application invariants

- Authorize the exact version and check quota before materializing an object.
- Keep canonical chunks encrypted, scoped to their owner, and verify authenticated
  decryption before granting access. Never store a raw data key.
- Delivery objects use unpredictable names, are created exclusively, are never
  reused across requests, and have `Cache-Control: private, no-store`.
- Never log signed URLs or cleartext. Failure before signing removes a partial
  object when possible; bucket lifecycle is the fallback. Never sign a URL if
  its delete task cannot be enqueued. Tasks delete only the exact expired generation.
- The signed URL is a bearer link and cannot be individually revoked before
  expiry without deleting the delivery object. Do not promise instant revocation.
- Reject expired or unauthorized shares before materialization; revalidate the
  authorized file/version and share before granting the link.
