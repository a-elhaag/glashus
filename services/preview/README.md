# Preview

Converts DOCX, XLSX and PPTX files to PDF with LibreOffice.

| Request | Answer |
| --- | --- |
| `POST /convert?type=docx` with the file as the body | The PDF |
| `GET /health` | 200 |

Errors: 415 not a supported Office file, 413 over 25 MB, 422 could not be
converted, 504 over 60 seconds.

The service reads no database or storage. Deploy it so that only the API may
call it, with one request at a time per instance.

## Run

Needs Docker. Run from the repository root.

```bash
docker build -f services/preview/Dockerfile -t glashus-preview .
docker run --rm -p 8080:8080 glashus-preview

curl --data-binary @report.docx "http://localhost:8080/convert?type=docx" -o report.pdf
```

Without Docker, set `SOFFICE_BIN` to a local LibreOffice and run
`pnpm --filter @workspace/preview build && pnpm --filter @workspace/preview start`.
