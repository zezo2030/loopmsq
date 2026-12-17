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

Only ZATCA is off. Everything else uses production's live keys and a copy of
its data: payments charge real cards, and WhatsApp, SMS, email and push reach
real customers. Scheduled jobs (gift expiry, subscription activation) run on
both servers, so customers can get the same notice twice.

- A refund from the demo dashboard refunds a real payment with Moyasar, while
  production still shows it as paid.
- A sale on the demo is real money with no ZATCA invoice and does not appear
  in production reports.
- Deleting a video or image on the demo deletes it from Cloudinary for production too.
- `WHATSAPP_ALLOWED_PHONES` (comma separated) can limit WhatsApp to test numbers.
- Login tokens use their own JWT secrets: production sessions do not work on the demo.

## App built for the demo

```text
flutter build apk --release \
  --dart-define=API_HOST=https://demo.kinetic-app-sa.org
```

## Refresh the demo data from production

On the server, `scripts/demo-refresh-data.sh` copies the production database,
uploads and app settings again. It replaces all demo data.
