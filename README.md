# Fleet tracker (demo)

Live map, truck list and fuel gauges. The trucks are simulated; no hardware is needed.

    npm install
    npm start        # then open http://localhost:4100

`npm test` checks the alert rules.

## Where things are

- `data/trucks.json`: the trucks, drivers and tank sizes (sample data)
- `lib/fleet.js`: latest state and alert rules (limits are at the top, in `RULES`)
- `lib/simulator.js`: the pretend trucks
- `public/`: the web page
- `scripts/fetch-routes.js`: change the cities, then run `npm run routes`

## Connecting real trackers

    DEVICE_KEY=choose-a-secret npm run live

Then send readings as JSON:

    POST /api/telemetry      header: x-device-key: choose-a-secret
    { "truckId": "T01", "lat": 41.31, "lon": 69.28, "speed": 62, "heading": 180, "fuelL": 340 }

Most GPS trackers speak their own protocol, so a small translator (or a service such as
Traccar or Wialon) is needed between the device and this endpoint.

## Before real use

There is no login, and data is lost when the server restarts. Add user accounts, a database
and HTTPS before putting it online. OpenStreetMap's public tiles are for light use only.
