# Scanner

Checks a file with ClamAV. This version scans a local file; the Eventarc trigger
(#29) and Sensitive Data Protection findings (#31) come later.

## Run

Needs Docker and about 4 GB of free memory. Run from the repository root.

```bash
docker build -f services/scanner/Dockerfile -t glashus-scanner .

# Clean file, EICAR and compressed EICAR against the real ClamAV
docker run --rm -v clamav-db:/var/lib/clamav glashus-scanner selftest

# Scan your own file
docker run --rm -v clamav-db:/var/lib/clamav -v "$PWD:/scan:ro" \
  glashus-scanner scan /scan/README.md
```

The `clamav-db` volume keeps the signatures between runs. The file must be
readable by other users, because the container does not run as root.

## Result

| Exit code | Output                           | Meaning                                |
| --------- | -------------------------------- | -------------------------------------- |
| 0         | `clean`                          | ClamAV found nothing                   |
| 1         | `blocked` and the signature name | Malware, or a file over a scan limit   |
| 2         | `error` or a `scanner:` message  | Not scanned. Never treat this as clean |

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

These cover the clamd protocol and the mirror logic with fakes. Detection is
covered by `selftest`.

## Limits and open items

- Files up to 512 MB are scanned (`clamd.conf`). Larger ones are refused. The
  product has no upload size limit yet, so this needs a decision.
- The mirror bucket, its permissions and the update schedule need an `infra`
  issue. The Cloud Storage path has not run against a real bucket yet.
