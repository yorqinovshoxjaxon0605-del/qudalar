# Qudalar (demo)

Live map, truck list and fuel gauges. The trucks are simulated but move in real time; no hardware is needed.

    npm install
    npm start        # then open http://localhost:4100

The first start prints a manager ID. Sign in with it, then create IDs for other people under
Users. If the last manager ID is lost, delete `data/access.json` and restart to get a new one.
To choose the first ID yourself (needed on hosts that wipe the disk), set `ADMIN_ID`.
`GUEST_ID` does the same for one view-only ID.

`npm test` checks the alert rules.

`/simple` shows the same data without the map, live location, zones, reports and service (a test version).

## Where things are

- `data/trucks.json`, `data/drivers.json`: the lists for the very first start only (tank sizes in litres; the page shows US gallons). After that managers add, change and remove trucks and drivers in the page
- `lib/fleet.js`: latest state and alert rules (fixed limits are at the top, in `RULES`; the rest are on the Settings page)
- `lib/simulator.js`: the pretend trucks
- `public/trucks.js`: the truck drawings
- `public/`: the web page (the default map area is `HOME` in `app.js`, set to the USA)
- `public/features.js`: zones, reports, service plans, settings, replay and map tools
- `public/sheet.js`: reads truck and driver lists from Excel or CSV and fills in missing tank sizes; only the list is sent, the file itself is never stored here
- `public/people.js`: driver history, handovers and users; `public/login.html`: the sign-in page
- `lib/access.js`: sign-in IDs; only a fingerprint of each is stored, in `data/access.json`
- `lib/charge.js`: what a driver owes at drop-off; `public/charges.js` shows it
- `lib/prices.js`: loads the weekly US average diesel price (EIA, through FRED)
- `lib/report.js`: trips, stops, totals and the safety score
- `lib/store.js`: saves zones, service plans and settings in `data/store-demo.json` or `data/store-live.json`
- `scripts/fetch-routes.js`: change the cities, then run `npm run routes`

## Connecting real trackers

    DEVICE_KEY=choose-a-secret npm run live

Then send readings as JSON:

    POST /api/telemetry      header: x-device-key: choose-a-secret
    { "truckId": "T01", "lat": 41.31, "lon": 69.28, "speed": 62, "heading": 180, "fuelL": 340 }

Add `"driverId": "D03"` when a driver takes the truck and `"driverId": null` when it is dropped off,
or change the driver on the truck's page.

Trackers with a DEF sensor can add `"defPct": 80`. Without one, the level typed in at drop-off is used
as the next driver's starting level.

Trackers that detect harsh driving can add `"event": "brake"`, `"accel"` or `"turn"`; it lowers the safety score.

Most GPS trackers speak their own protocol, so a small translator (or a service such as
Traccar or Wialon) is needed between the device and this endpoint.

## Database

Set `DATABASE_URL` to a Postgres address and everything is kept there: users, settings, handovers,
charges, and a week of positions and alerts (`lib/db.js`). Without it, files in `data/` are used and
positions are lost at a restart. `render.yaml` creates the database on Render. Its free plan ends
30 days after creation, so move to a paid plan before then.

## Before real use

Use a database and HTTPS. OpenStreetMap's public tiles are for light use only.
