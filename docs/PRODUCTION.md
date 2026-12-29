# Production operations guide

This release is hardened for a single inspection site running one Python process behind a trusted HTTPS reverse proxy. It is not a multi-tenant fleet platform. Use one runtime directory and one active server process per site.

## Required configuration

Run `setup.ps1`, then copy `.env.example` to `%LOCALAPPDATA%\PreopInspector\.env`. For the production profile set:

```text
PREOP_ENV=production
PREOP_ALLOWED_HOSTS=inspection.example.com
PREOP_AUTH_USER=operator@example.com
PREOP_AUTH_PASSWORD=a-unique-password-of-at-least-12-characters
PREOP_HTTPS=1
GEMINI_API_KEY=your-private-key
```

The proxy must terminate TLS, preserve the original `Host` header, forward `Authorization`, and limit request bodies to at least 96 MB. Bind the Python process to `127.0.0.1`; do not expose port 3000 directly. Replace the shared Basic credential with site identity/RBAC before multiple roles or tenants use the system.

Run the fail-fast check and start:

```powershell
& "$env:LOCALAPPDATA\PreopInspector\.venv\Scripts\python.exe" .\scripts\preflight.py --production
.\run-production.ps1
```

For the single-site Windows pilot, install the per-user runtime once with `install-runtime-task.ps1`. It starts the portal at sign-in, runs while on battery, prevents duplicate instances, and asks Task Scheduler to restart failures. Use `uninstall-runtime-task.ps1` to remove it. Logs are written under `%LOCALAPPDATA%\PreopInspector`.

`GET /api/health` is an unauthenticated liveness endpoint with no dependency details. `GET /api/ready` is authenticated and verifies the SQLite database, audit chain, model availability, and production configuration. Monitor both; remove an instance from service when readiness returns 503.

## Records and audit

Version 1.3.0 adds seven-stage guided capture for the CAT and Komatsu loader pilots, English-only dictation, and timestamped fault evidence. Review the proposed stage order with the site procedure owner before rolling it out. The operator identity is a declaration tied to the selected asset and saving account. Keep badges and faces out of walkaround footage; if vision is configured, selected frames and nearby inspection statements go to Gemini.

Video segments larger than 2 MiB upload in bounded chunks. The phone retains the original recording until the server acknowledges the complete file. Reconnecting or reloading resumes from the last acknowledged bytes. The proxy must forward the `Content-Range` request header.

Inspection records, video, speech models, and private configuration live under `%LOCALAPPDATA%\PreopInspector`. SQLite uses WAL, full synchronous writes, a busy timeout, and atomic video replacement. Every accepted inspection save and machine reset appends a hash-linked audit event with the authenticated actor. Reset removes the current inspection payload and video as requested by the operator, while preserving tombstones, legacy payload hashes, and the audit chain.

The chain detects modification or deletion after the fact; it does not prevent an administrator with host access from replacing the whole database and backups. Copy verified backups to separate access-controlled storage for stronger evidence retention.

## Backup and recovery

Create a consistent SQLite snapshot plus video evidence and verify every SHA-256 entry:

```powershell
.\backup.cmd
.\backup.cmd --verify "$env:LOCALAPPDATA\PreopInspector\backups\preop-backup-YYYYMMDDTHHMMSSZ.zip"
```

Schedule this after each shift and copy the verified archive off-host. Keep a retention policy approved by the safety/privacy owner. Recovery is intentionally manual: stop the service, preserve the failed runtime directory, verify the archive, extract `data` into a fresh runtime directory, run `scripts\preflight.py --production`, and then restart. Test that procedure on a separate machine before go-live.

## Go-live checks

1. Run both automated suites and production preflight.
2. Verify phone camera/microphone permissions over the final HTTPS hostname.
3. Complete one known-good and one known-fault inspection; confirm report, retained video, transcript corrections, and AI limitations.
4. Create and verify a backup, then perform a recovery drill on a separate runtime directory.
5. Confirm wrong hosts/origins and missing credentials are rejected, and secrets never appear in browser or logs.
6. Label AI output as decision support; the operator remains responsible for the physical inspection and stop-work decision.
7. Pin and record checklist, app, speech-model, and Gemini model versions before the pilot.

## Operational limits

Release 1.1.0 adds bounded HTTP/inference admission, a vision circuit breaker, in-flight deduplication, short-lived memory caching, authenticated metrics, evidence-bound reviews, and revision-checked autosaves. See [CORE_HARDENING.md](CORE_HARDENING.md) for exact limits and the repeatable accuracy/load gates.

The server is designed for a small pilot workload. It rate-limits each source IP, uses bounded request sizes, and serializes live speech inference, but it does not provide multi-process job queues, centralized identity, object storage, cross-site replication, or high availability. Move those components to managed infrastructure before fleet-wide rollout. Field acceptance still requires labeled audio/image tests for the actual phones, accents, lighting, noise, and connectivity.
