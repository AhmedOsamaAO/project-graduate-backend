# Matched restore rehearsals

## 2026-12-02 — issue #27 candidate

**Result: passed with synthetic data.** Operator: issue #27 implementation
session (`Elazawy` workspace). Candidate revision: `3fb9a98` (not a production
tag). Pair: `20261202T113230Z`. Next clean-machine rehearsal due **2027-06-02**;
the [release runbook](operations-runbook.md) also requires verification on a
restored copy before every release.

| Check | Observed result |
| --- | --- |
| Clean target | Fresh Debian 13.8 KVM guest with PostgreSQL 19.0, Node 24.15.0, systemd and nginx. The backup source was a separate local PostgreSQL cluster and private directory containing only synthetic records. |
| Matched pair | Stopped the source app, captured a custom-format `pg_dump` and the entire private storage tree with no running writer, and transferred the read-only pair over SSH to the guest. The received manifest matched the source and all four entries (`database.dump`, `storage.tar`, `release-tag`, `sample`) passed SHA-256 verification before restore. |
| Restore and migrations | Restored both artifacts to a new database and empty storage on the guest. `prisma:deploy` found all 13 migrations already applied and no pending migration. |
| Sessions | One inherited session before the purge, zero afterward and still zero after both smoke checks. Signed in anew for the sample download. |
| Startup reconciliation | The captured upload had been interrupted after its final file was prepared, before publication. Startup marked it `FAILED` with `UPLOAD_INTERRUPTED` and removed the uncommitted file; all three published files remained and there were no pending operations. Office traffic remained gated. |
| Sample and smoke | Both production smoke commands passed, including matching loopback and HTTPS app instances. The authenticated HTTPS download of sample document `1` matched the captured SHA-256 digest. |
| Service control | The example unit enabled successfully, restarted with a new healthy PID after SIGKILL, stopped and drained, and refused to start while runtime-masked. The example nginx configuration passed `nginx -t`. |
| Full path on restore | Stopped and masked the service and ran `npm run test:record-path:restored` against the operator-marked copy as the service UID: 1 test passed, including byte-for-byte download after app restart. |
| Crash verification | `npm run test:file-crash`: 9 of 9 SIGKILL cut points passed on disposable databases. |

Manifest SHA-256:
`f5316a707c18d29eee20f582d0b4d85a50237676f4bc3fa688d63a4fc04bb55b`.

The source and guest shared physical hardware. This demonstrates cross-machine
transfer and clean restore; the second physical backup location and office
infrastructure remain go-live checks.
