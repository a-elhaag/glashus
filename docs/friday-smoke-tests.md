# Friday smoke tests (dev)

Run this checklist on `dev` every Friday after merging weekly work (see [team-and-workflow.md](team-and-workflow.md)).

## Automated API verification

```bash
pnpm --filter @workspace/api test
pnpm --filter @workspace/api typecheck
```

## Sharing & security smoke checklist

| # | Case | Steps | Expected result |
| --- | --- | --- | --- |
| 1 | **EICAR upload & blocked share** | Upload a `.txt` containing the standard EICAR test string (`X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`), complete upload, and attempt `POST /v1/shares` for that file. | Scan marks file `scanStatus: "blocked"`, deletes quarantine object, writes `scan.blocked` audit event, and `POST /v1/shares` rejects with `400` (`Only active clean files can be shared.`). |
| 2 | **PII / sensitive file & redacted share** | Upload a `.txt` with email, IBAN, or API key; check findings; set `originalBlocked: true` (`PATCH /v1/files/{id}`); attempt unredacted share, then create a `redacted: true` share and unlock it. | Findings are stored masked (no raw PII); unredacted share returns `403`; redacted share succeeds (`201`), writes redacted copy with PII masked, and `unlock` returns a ~60s signed URL to `redacted/{fileId}`. Non-text redacted shares return `400`. |
| 3 | **Expired link** | Create a share link and set/wait until `expiresAt` is in the past; call `GET /v1/public/shares/{shareId}` and `POST /v1/public/shares/{shareId}/unlock`. | Metadata shows `expired: true`; `unlock` returns `403` (`This share link has expired.`), does not increment `downloads`, and issues no signed URL. |
| 4 | **Wrong PIN & lockout** | Create a PIN-protected share; submit a missing or wrong PIN (`unlock`); repeat wrong PIN 5 times, then submit the correct PIN on the 6th attempt. | Wrong/missing PIN returns `403` (`Incorrect PIN.`) and increments `failedAttempts`. A correct PIN before 5 failures succeeds (`200`) and resets `failedAttempts` to `0`. After 5 failures, the 6th attempt returns `403` (`Too many wrong PINs. This share link is locked.`) even with the right PIN. |
| 5 | **Download/view cap reached** | Create a share with `maxDownloads: 2`; unlock twice, then inspect metadata and attempt a 3rd unlock. Also verify owner monthly 10 GB cap (`FREE_MONTHLY_DOWNLOAD_CAP_BYTES`). | 3rd unlock returns `403` (`Download limit reached for this share link.`) and metadata shows `limitReached: true`, `downloadsRemaining: 0`. Exceeding owner monthly 10 GB cap returns `429` and rolls back the link's `downloads` increment. |
| 6 | **Revoked link** | Create a public share (`audience: "anyone"`), revoke via `DELETE /v1/shares/{id}` (or `POST /v1/shares/revoke-public`), then inspect metadata and attempt `unlock`. | Revoked share disappears from `GET /v1/shares`, file exposure recomputes (`private` if no other active shares), metadata shows `revoked: true`, and `unlock` returns `403` (`This share link was revoked.`). `revoke-public` preserves `specific_people` shares. |
| 7 | **Specific-people recipient check** | Create a `specific_people` share for `invited@example.com`; attempt `unlock` unauthenticated, with a different verified email, and with `invited@example.com`. | Unauthenticated or wrong-email callers receive `403` (`Sign in with the invited email to open this share.`); matching verified email unlocks (`200`). |
