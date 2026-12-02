# Synthetic demonstration data

Use a disposable development database and its own `PRIVATE_STORAGE_ROOT`. Stop the app and other writers while seeding. Apply the migrations with `npm run prisma:deploy`, then have the **development database owner** opt that database in:

```sql
COMMENT ON DATABASE graduate_demo IS 'graduate-demo-only';
```

Replace `graduate_demo` with your development database name. Set `DATABASE_URL` to its usual restricted runtime login and load the other development settings from `.env.example`.

```sh
npm run demo:build
NODE_ENV=development npm run demo:seed
```

The standard application build excludes the demo command. The demo build goes to `dist-demo/`, which is for development only. The command checks both environment mode and the connected database's owner-set marker. It accepts an otherwise empty database containing the fixed institution and faculty from migrations. If the database already contains any other application records, `--allow-non-empty` must be supplied explicitly:

```sh
NODE_ENV=development npm run demo:seed -- --allow-non-empty
```

Each run appends a distinct synthetic set and prints its student, document, enrollment, supervisor and thesis IDs. It creates a staff actor solely for attribution with a random, undisclosed password. Provision your own demo login with the [staff account command](operator-accounts.md). The generated records include a selected placeholder photo, qualification transcript, external supervisor approval evidence, a master's thesis team, and a professional enrollment with an academic supervisor.

Workflows commit individually. If seeding is interrupted, recreate the disposable environment for a clean run, or explicitly append a fresh set.
