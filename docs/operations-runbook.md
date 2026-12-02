# Graduate Records operations runbook

Use a dedicated Linux host on the office network. Serve the static frontend and
API from one trusted HTTPS origin. Bind Nest and PostgreSQL to loopback; allow
HTTPS only from networks approved by university IT, including any approved remote
route. Keep the host clock NTP-synced and apply OS updates in maintenance windows.
Verify disk sizing against actual volume (allow at least twice the expected live
volume), including space for a matched local backup and a restore.

## Operator commands

Use the Node version in `.nvmrc`, install with `npm ci`, and run `npm run build`
from the release directory. Keep dev dependencies there for Prisma's CLI. Use
[operator account setup](operator-accounts.md) for PostgreSQL roles, grants and
staff password input. Keep the runtime environment separate from the
operator-only migration environment and outside the repository. Set
`NODE_ENV=production`, `HOST=127.0.0.1`, `PORT=3000`, a single HTTPS
`FRONTEND_ORIGINS` entry, `COOKIE_SECURE=true`, `CSRF_MODE=synchronizer` and the
absolute `PRIVATE_STORAGE_ROOT`; see [`.env.example`](../.env.example).

| Task | Command | Context |
| --- | --- | --- |
| Validate schema | `npm run prisma:validate` | Release tree |
| Deploy migrations | `npm run prisma:deploy` | Operator, `MIGRATION_DATABASE_URL` |
| Provision staff | `npm run staff -- create --operator 'Name' --username office.user --full-name 'Office User'` | Runtime env, password by protected prompt or stdin |
| Clean expired sessions | `npm run session:cleanup` | Runtime env; the service also runs this periodically |
| Production smoke, migration check | `npm run smoke -- --migrations` | Operator, both connection URLs; use `npm run prisma:status` for status diagnostics |
| Production smoke, runtime check | `npm run smoke` | Service UID, production runtime env |
| Full record path | `npm run test:record-path` | Disposable test database and storage |
| Full record path on restored copy | `npm run test:record-path:restored` | Isolated restored database and storage described below |
| Process-crash exercises | `npm run test:file-crash` | Disposable test databases and storage; runs all five upload and four deletion SIGKILL cases |

Both smoke commands must exit zero. The migration check confirms both
connections land on the same database, then checks the deployed tag's Prisma
migration history. Run the runtime check with the same
configuration and filesystem permissions as the service. It checks the effective
runtime role via the startup privilege assertion and application grants, confirms
the fixed institution and faculty, checks that the directories and a sample object
(if one exists) can be read, and verifies that `GET /api/docs-json` over the
configured HTTPS origin serves the same running instance as the loopback
listener. It starts no executor, creates
no directories, and neither logs in nor writes records, sessions, or history.
With an internal CA, configure Node's trust using `NODE_EXTRA_CA_CERTS` pointing
to the approved CA certificate. Never disable certificate validation.

## Service and proxy

Example layout: `/srv/graduate/releases/<tag>` contains trusted built releases;
`/srv/graduate/current` points to the active release. Serve static files from
`/srv/graduate/frontend`. Run Nest as the dedicated non-login `graduate` user.
Keep `/var/lib/graduate/storage` private (directory mode `0700` and owner
`graduate`); the operator accesses it via controlled privilege escalation. Keep
`/etc/graduate/runtime.env` root-owned, readable only by the operator and service
account (for example, `root:graduate`, `0640`, with a restricted parent).
Keep the migration env file operator-only (`0600`). Put only `KEY=value` settings
in these files; never include migration credentials in the runtime file.

Install the unit at `/usr/local/lib/systemd/system/graduate.service` so a runtime
mask under `/run/systemd/system` takes precedence. Do not install a second full
unit at `/etc/systemd/system/graduate.service`. Use the verified Node installation
at `/opt/node` in this example.

```ini
[Unit]
Description=Graduate Records API
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=exec
User=graduate
Group=graduate
WorkingDirectory=/srv/graduate/current
EnvironmentFile=/etc/graduate/runtime.env
ExecStart=/opt/node/bin/node dist/main.js
Restart=on-failure
RestartSec=5s
KillSignal=SIGTERM
TimeoutStopSec=infinity
UMask=0077
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

Use `systemctl daemon-reload` and `systemctl enable graduate.service`; start it
after initial deploy. `systemctl stop` waits for the HTTP and file-operation
drain. Investigate a hung drain rather than treating a forced kill as a clean
stop. Send app logs to the journal and configure host log rotation. Confirm
boot and restart-after-failure behavior before go-live.

Example nginx site; the maintenance include is an empty root-owned file during
normal service. The operator can replace its contents with `allow 127.0.0.1;`
`allow ::1;` and `deny all;` (one directive per line), then run `nginx -t` and
reload to keep the office closed while allowing local HTTPS verification. Ensure
the configured hostname resolves locally to a loopback address during this
maintenance check and that nginx has no conflicting per-location ACLs.

```nginx
server {
    listen 443 ssl;
    server_name records.faculty.example;
    ssl_certificate     /etc/graduate/tls/fullchain.pem;
    ssl_certificate_key /etc/graduate/tls/key.pem;
    include /etc/graduate/nginx-access.conf;

    root /srv/graduate/frontend;
    location / {
        try_files $uri $uri/ /index.html;
    }

    location /api/ {
        # Set above UPLOAD_MAX_BYTES to allow for the multipart envelope.
        client_max_body_size 11m;
        proxy_http_version 1.1;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
}
```

Install a certificate trusted by office machines and the operator. Verify HTTPS
with normal certificate checks from the office and approved remote route, and
verify neither PostgreSQL nor Nest can be reached directly from those networks.

## Matched nightly backup

Use a root-owned nightly systemd timer or cron job with a maintenance window.
Keep **14 daily, 8 weekly, and 12 monthly verified pairs** at a second physical
location with access restricted to backup/restore operators. Maximum acceptable
loss is one working day. Keep the entire pair together when promoting retention
copies; permanently deleted documents can remain in backups until expiration.
Check free space, service state and last verified off-host success weekly and
after incidents. A timer's successful launch is not evidence of a backup.

Have every operator writer (including migrations, account commands, manual
session cleanup, restore and any direct DB/file maintenance) take the same
exclusive host lock, `/run/lock/graduate-maintenance.lock`, and prohibit
uncoordinated writers. Disable other schedulers/supervisors and verify there are
no instances outside the service unit. Keep PostgreSQL available for the dump,
but perform no writes to the application database or storage during capture.
For example, wrap a standalone cleanup in the lock (run from the active
release directory):

```sh
sudo flock -x /run/lock/graduate-maintenance.lock \
  sudo -u graduate env PATH=/opt/node/bin:/usr/bin:/bin \
  /opt/node/bin/node --env-file=/etc/graduate/runtime.env \
  /opt/node/lib/node_modules/npm/bin/npm-cli.js run session:cleanup
```

Use a protected libpq service/password file for `graduate_backup`; set the
connection to the application database with rights to dump all its objects and
data (including history, file operations, and `_prisma_migrations`). Do not
pass a password in a command argument.

Example capture, run as root in a dedicated shell with `set -euo pipefail`.
Precreate `/srv/graduate-backups` as `0700`. Set `tag` to the deployed tag and
`storage` to the service's actual storage root. The sample query records only
the ID/digest in the pair and allows a fresh installation with no available file.

```bash
set -euo pipefail
umask 077
exec 9>/run/lock/graduate-maintenance.lock
flock -x 9
tag='<deployed-tag>'
storage=/var/lib/graduate/storage
id="$(date -u +%Y%m%dT%H%M%SZ)"
pair="/srv/graduate-backups/$id"
capture="$(mktemp -d /srv/graduate-backups/.capture.XXXXXX)"
test ! -e "$pair"

systemctl mask --runtime --now graduate.service
test "$(systemctl show -p LoadState --value graduate.service)" = masked
test "$(systemctl show -p ActiveState --value graduate.service)" = inactive
# Confirm any other writers/executors and operator jobs have drained and stayed stopped.

pg_dump --dbname=service=graduate_backup --format=custom --file="$capture/database.dump"
tar --create --file="$capture/storage.tar" --directory="$storage" .
printf '%s\n' "$tag" > "$capture/release-tag"
sample="$(psql service=graduate_backup -XAt -v ON_ERROR_STOP=1 -F ' ' -c \
  "SELECT id, storage_key FROM public.document
    WHERE availability = 'AVAILABLE' ORDER BY id LIMIT 1")"
if [[ -n "$sample" ]]; then
    read -r document_id storage_key <<< "$sample"
    [[ "$storage_key" =~ ^[0-9a-f]{64}$ ]]
    digest="$(sha256sum "$storage/objects/$storage_key")"
    printf '%s %s\n' "$document_id" "${digest%% *}" > "$capture/sample"
else
    printf '%s\n' 'no available document' > "$capture/sample"
fi
pg_restore --list "$capture/database.dump" >/dev/null
tar --list --file="$capture/storage.tar" >/dev/null
(cd "$capture" && sha256sum database.dump storage.tar release-tag sample > SHA256SUMS)
chmod a-w "$capture" "$capture"/*
mv -T "$capture" "$pair"
sync -f "$pair"

systemctl unmask --runtime graduate.service
systemctl start graduate.service
flock -u 9
```

Both the `staging` and `objects` directories are captured. An interrupted
operation can be in the pair if its durable DB intent and files were captured
while no physical work was in flight. Do not delete files or edit the journal to
“clean up” a backup. If capture fails, the shell leaves the service masked if
it had already been stopped. Investigate and either recapture while quiescent
or deliberately unmask/start the service and report a failed backup. Never
publish a partial capture. Keep the mask and writer embargo in place through
capture; if the host reboots or this protection otherwise lapses, recapture.

After the local pair is complete and read-only, send it to a fresh staging
directory on the off-host repository and verify the **remote bytes** before
publishing. Example with an SSH account restricted to its backup repository and
an already verified host key:

```bash
remote=backup@backup-vault.example
incoming="$(ssh "$remote" "umask 077 && mktemp -d /srv/graduate-backups/.incoming-$id.XXXXXX")"
rsync -rt "$pair/" "$remote:$incoming/"
manifest="$(sha256sum "$pair/SHA256SUMS")"
ssh "$remote" "set -eu; umask 077; cd '$incoming'
  test \"\$(sha256sum SHA256SUMS | cut -d' ' -f1)\" = '${manifest%% *}'
  sha256sum --check --strict SHA256SUMS
  chmod a-w . ./*
  test ! -e ../$id
  mv -T '$incoming' ../$id
  sync -f ../$id"
```

Log the pair ID, tag and verification time only after the remote command
succeeds. On failure keep the immutable local pair, retry using fresh remote
staging, and report the failed run; do not prune the last good recovery point.

## Restore, reconcile and verify

1. Gate all staff traffic at nginx, acquire the maintenance lock and stop,
   drain and mask the service as for backup. Obtain one verified off-host pair
   and check `sha256sum --check --strict SHA256SUMS` before using either
   artifact. Read `release-tag` and keep any displaced database/files together
   offline until recovery is accepted.
2. Use compatible PostgreSQL server/client versions, a **new empty** database
   owned by the migration login, and an empty private storage directory on one
   filesystem. On a clean server create the restricted non-login
   `graduate_runtime` group **before** restore (its ACLs are in the dump, but
   roles/passwords are not). Create a fresh non-owner login inheriting only
   `graduate_runtime`, as in [role setup](operator-accounts.md). Do not run
   migrations to initialize the empty DB before restoring it. Example, with
   `graduate_restore` a libpq service for the new DB's owner and `restored_storage`
   an already-created empty directory:

   ```bash
   pg_restore --dbname=service=graduate_restore --no-owner --single-transaction \
     --exit-on-error "$pair/database.dump"
   tar --extract --file="$pair/storage.tar" --directory="$restored_storage" --no-same-owner
   chown -R graduate:graduate "$restored_storage"
   chmod 0700 "$restored_storage" "$restored_storage/staging" "$restored_storage/objects"
   psql service=graduate_restore -X -v ON_ERROR_STOP=1 \
     -c 'DELETE FROM public.staff_session;'
   ```

   Preserve ACLs (do not pass `--no-acl`). Validate that the files were restored
   on the expected mount; never merge them into a live directory. All staff
   must sign in again.
3. Point the service and migration environment at the restored DB, service
   login and restored private directory. Start the restored tag for rollback,
   or first run `npm run prisma:deploy` from the candidate tag on the rehearsal
   copy. With staff traffic still blocked, unmask and start the single service
   instance. Its startup reconciliation runs before the HTTP listener opens.
   `systemctl start` can return before Nest is listening. Wait for the local
   HTTP surface using the configured HTTPS origin (allow time for recovery;
   if the bounded wait expires, inspect the journal before deciding to roll
   back):

   ```sh
   curl --fail --silent --show-error --retry 12 --retry-delay 5 --max-time 5 \
     --output /dev/null https://records.faculty.example/api/docs-json
   ```

   Check the journal and query the restored DB as owner:

   ```sql
   SELECT id, kind, status, error_code
     FROM public.file_operation
    WHERE status IN ('IN_PROGRESS', 'CLEANUP_PENDING');
   ```

   Require zero rows before admitting traffic. If repair is needed, keep
   traffic blocked, investigate the pending operation/storage, and let the
   executor retry. Do not force a tombstone or discard durable intent.
4. Run both smoke checks. Sign in with an authorized staff account and download
   the document ID in `sample` through the restored service with `GET
   /api/v1/documents/<id>/download?includeArchived=true` so archived parents or
   archived documents do not hide an available file.
   Compare its `sha256sum` with the recorded digest. When the pair says there
   was no available document, record that explicitly; for a planned rehearsal,
   use a pair with a known sample. Remove the local sample download when done.
5. Before **each** release, repeat the restore on an isolated rehearsal copy
   of the latest verified pair and apply the candidate tag's migrations there.
   After the sample check, stop the rehearsal service so it cannot reconcile
   alongside the test. Use a separate loopback-only PostgreSQL instance/port,
   database `graduate_rehearsal`, login `graduate_rehearsal_app` and a private
   directory named `graduate-rehearsal-storage`. As its owner mark only that
   disposable database with
   `COMMENT ON DATABASE graduate_rehearsal IS 'graduate-rehearsal-only';`. With
   `REHEARSAL_DATABASE_URL` set to that runtime login's explicit-port URL and
   `REHEARSAL_STORAGE_ROOT` to the absolute directory, run:

   ```sh
   npm run test:record-path:restored
   ```

   This uses the same E2E path as `npm run test:record-path`: it **writes**
   synthetic records to the supplied restore and restarts the test app against
   that copy. It never uses the live `DATABASE_URL`. Discard the rehearsal DB
   and files afterward. Real records stay on the office host; use synthetic
   data for clean-machine rehearsals outside that host.
6. On a live restore reopen traffic only after startup reconciliation, smoke
   and a sample check pass. Check HTTPS and normal staff sign-in after reopening.

## Manual release and rollback

Schedule releases outside office hours. Record the current and candidate tag.
Run typecheck, build, lint, format check, unit, database and E2E suites, and the
process-crash command. Complete the restored-copy verification above before
releasing. Make and verify a fresh matched backup for rollback before any live
change. On the host, use the maintenance access rules and the shared lock to
prevent staff/operator writes until verification. For this pre-update capture,
skip the nightly procedure's unmask/start and unlock steps. Keep the service
stopped and masked and hold the lock through transfer, verification and
deployment; this also prevents intervening background writes.

1. Verify and build the exact tagged release in a new release directory
   (`git worktree add --detach /srv/graduate/releases/<tag> <tag>`, `npm ci`,
   `npm run prisma:validate`, `npm run build`). Retain the previous release and
   its frontend assets. Keep the release tree non-writable by the service user.
2. Stop/drain and runtime-mask the service. Apply migrations from the new
   release directory using the separate owner environment, for example:

   ```sh
   PATH=/opt/node/bin:$PATH /opt/node/bin/node --env-file=/etc/graduate/migration.env \
     /opt/node/lib/node_modules/npm/bin/npm-cli.js run prisma:deploy
   ```

3. Publish the matching frontend build and switch `/srv/graduate/current`
   atomically (create a new symlink beside it and `mv -T` over the old link).
   Unmask and restart `graduate.service`. Wait for the HTTP listener as in the
   restore steps, inspect the journal and check for pending file operations.
4. From the active release, run the migration check as the operator with both
   env files (the service itself only loads the runtime env):

   ```sh
   env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH=/opt/node/bin:$PATH \
     /opt/node/bin/node --env-file=/etc/graduate/runtime.env \
     --env-file=/etc/graduate/migration.env \
     /opt/node/lib/node_modules/npm/bin/npm-cli.js run smoke -- --migrations
   ```

   Then check the runtime with the service env and UID:

   ```sh
   sudo -u graduate env PATH=/opt/node/bin:/usr/bin:/bin \
     /opt/node/bin/node --env-file=/etc/graduate/runtime.env \
     /opt/node/lib/node_modules/npm/bin/npm-cli.js run smoke
   ```

   After both pass, remove the temporary nginx access rules and reload. Record
   the release tag, date, off-host backup ID and verification results.
5. On migration/startup/smoke failure leave staff traffic gated, stop and drain
   the service, and restore **both** components of the verified pre-update
   pair with the previous tag and frontend as above. Clear sessions and verify
   reconciliation and the sample again. Do not use down-migrations, switch only
   the code, or combine artifacts from different captures.

## Rehearsal record

Before go-live and at least every six months, restore and verify a matched pair
on a clean machine. Record UTC date, operator, reviewed revision and pair ID,
machine/OS/DB version, off-host checksum result, session purge, reconciliation,
sample checksum match, full-path and smoke results, and next due date. Do not
attach passwords, cookies, private storage names, or record contents. See
[recorded rehearsals](restore-rehearsals.md).
