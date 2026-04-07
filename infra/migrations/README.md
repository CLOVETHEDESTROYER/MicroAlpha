# Migrations

Apply migrations manually in order:

1. `0001_phase2_core_tables.sql`
2. `0002_phase3_features_table.sql`

Example (local docker postgres):

```bash
docker exec -i microalpha-postgres psql -U microalpha -d microalpha < infra/migrations/0001_phase2_core_tables.sql
docker exec -i microalpha-postgres psql -U microalpha -d microalpha < infra/migrations/0002_phase3_features_table.sql
```

Conventions:

- Use incremental migration filenames: `0003_<name>.sql`
- Store all timestamps in UTC (`TIMESTAMPTZ`)
- Market event tables must include `market_id` + `timestamp`
