# Scanner

Checks a file for malware with ClamAV, then for sensitive data with Sensitive
Data Protection. On Cloud Run it runs as `glashus-scanner` (`serve`) and is
called by Eventarc when a file arrives in the quarantine bucket. The commands
below check a local file.

## Run

Needs Docker and about 4 GB of free memory. Run from the repository root.

```bash
docker build -f services/scanner/Dockerfile -t glashus-scanner .

# Clean file, EICAR and compressed EICAR against the real ClamAV
docker run --rm -v clamav-db:/var/lib/clamav glashus-scanner selftest

# Check your own file for malware only
docker run --rm -v clamav-db:/var/lib/clamav -v "$PWD:/scan:ro" \
  glashus-scanner scan /scan/README.md
```

The `clamav-db` volume keeps the signatures between runs. The file must be
readable by other users, because the container does not run as root.

## Sensitive data findings

Give a user id and a file id to also inspect a clean file and save what is found:

```bash
docker run --rm -v clamav-db:/var/lib/clamav -v "$PWD:/scan:ro" \
  -e GCP_PROJECT_ID=<project> \
  glashus-scanner scan /scan/<file> <uid> <fileId>
```

This needs:

- Application Default Credentials. Outside Google Cloud, mount a key file that
  the container user can read and point `GOOGLE_APPLICATION_CREDENTIALS` at it.
- The Sensitive Data Protection and Firestore permissions.
- An existing `users/{uid}/files/{fileId}` document.

It looks for IBANs, card numbers, Egyptian national IDs, US social security
numbers, API keys, passwords, tokens and other credentials.

Findings go to `files/{fileId}/findings` with `type`, `location`, `maskedValue`,
`detector` and `safe`. `findingCount` on the file counts those not marked safe.

- Raw values are never stored or printed. IBANs and API keys keep their first and
  last 4 characters, national IDs and card numbers their last 4, and passwords,
  tokens and other secrets nothing.
- A rescan replaces the findings. A `safe` mark stays only if the type and masked
  value are unchanged, and is dropped for fully hidden values.
- If any part of the text cannot be inspected, nothing is saved.

## Result

| Exit code | Output                           | Meaning                               |
| --------- | -------------------------------- | ------------------------------------- |
| 0         | `clean`                          | ClamAV found nothing                  |
| 1         | `blocked` and the signature name | Malware, or a file over a scan limit  |
| 2         | `error` or a `scanner:` message  | Scan incomplete. Never treat as clean |

With a user id and file id, a `clean` line also says what happened to the
sensitive data check:

| Output                         | Meaning                              |
| ------------------------------ | ------------------------------------ |
| `N sensitive finding(s) saved` | Inspected and saved                  |
| `sensitive data NOT checked`   | Not text, or over 10 MB. Exit code 0 |

When a file is not checked, its stored findings are left as they are.

## Signature database

| `CLAMAV_DB_BUCKET` | Where signatures come from                               |
| ------------------ | -------------------------------------------------------- |
| set                | Only the private mirror in that Cloud Storage bucket     |
| empty              | ClamAV's servers through `freshclam` (local development) |

`update-mirror` downloads the mirror, brings it up to date with `freshclam` and
uploads the result. It is meant to run on a schedule.

```bash
docker run --rm -e CLAMAV_DB_BUCKET=<bucket> glashus-scanner update-mirror
```

Outside Google Cloud the container also needs Application Default Credentials.

## Tests

```bash
pnpm --filter @workspace/scanner test
```

These cover the clamd protocol, the mirror logic, masking, the DLP requests and
responses, text splitting, findings and saving, all with fakes. Malware detection
is covered by `selftest`.

## Limits and open items

- Files up to 512 MB are scanned for malware (`clamd.conf`). Larger ones are
  refused. The product has no upload size limit yet, so this needs a decision.
- Only UTF-8 and UTF-16 text up to 10 MB is inspected for sensitive data. PDF,
  Office files and images are not.
- DLP returns at most 3000 findings per request. A chunk with more makes the scan
  fail.
- All findings of a file are written in one transaction, so a file with a very
  large number of them may exceed Firestore's request size limit.
- The API also writes `files/{fileId}/findings` with its own pattern scanner
  (`services/api/src/core/scanner.ts`). One of the two should own them.
- The mirror bucket (`glashus-dev-clamav-db`) is filled by the
  `glashus-scanner-update-mirror` Cloud Run job.
