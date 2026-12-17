# Demo environment

`https://demo.kinetic-app-sa.org` is a copy of production for testing updates
before they reach customers. It runs on the production server beside it, in
`/opt/loopmsq-demo`, with its own database, Redis and containers
(`docker-compose.demo.yml`, project `loopmsq-demo`).

## Flow

1. Merge or push changes to `develop`. The `Deploy demo` workflow updates the demo.
2. Test on the demo (dashboard in the browser, app built for the demo).
3. When it works, merge `develop` into `master`: that deploys production.

## What differs from production

| | Demo |
| --- | --- |
| Data | Copy of the production database and uploads at copy time |
| ZATCA | Off |
| SMS, email | Off (OTP codes appear in the API log) |
| WhatsApp | On. `WHATSAPP_ALLOWED_PHONES` (comma separated) limits it to test numbers |
| Push | On, but device tokens are wiped on copy: only phones that sign in to the demo app get them |
| Payments | Moyasar keys from the demo `.env` (use test keys) |
| Cloudinary | Off: it is shared with production |
| Login tokens | Own JWT secrets: production sessions do not work on the demo |

The demo `.env` reuses production's `ENCRYPTION_KEY`, so the copied phones and
passwords stay readable.

## App built for the demo

```text
flutter build apk --release \
  --dart-define=API_HOST=https://demo.kinetic-app-sa.org \
  --dart-define=MOYASAR_PUBLISHABLE_KEY=<pk_test_...>
```

## Refresh the demo data from production

On the server, `scripts/demo-refresh-data.sh` copies the production database,
uploads and app settings again, then wipes push tokens. It replaces all demo data.
