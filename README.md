# homebridge-gas-cost-tracker

Every minute, records a thermostat's `CurrentHeatingCoolingState` and a hot-water switch's `On` state to SQLite, and serves estimated gas cost over a REST API.

## Install & build

    npm install
    npm run build
    npm link            # or copy into your Homebridge node_modules

## Config (Homebridge UI, or config.json)

    {
      "platform": "GasCostTracker",
      "name": "Gas Cost Tracker",
      "thermostat": "Thermostat 1",
      "hotWaterSwitch": "Thermostat 1 Hot Water",
      "gasPricePencePerM3": 192.5,
      "standingChargePencePerDay": 16.95,
      "boilerRateM3PerMin": 0.00925,
      "vatRate": 0.05,
      "homebridgeUiUrl": "http://192.168.1.108:8581",
      "homebridgeUiUsername": "sel",
      "homebridgeUiPassword": "password",
      "apiHost": "192.168.1.108",
      "apiPort": 8591,
      "apiToken": ""
    }

`thermostat` / `hotWaterSwitch` match a service name (case-insensitive) or a uniqueId.

To get your `boilerRateM3PerMin` take a starter reading of your gas meter. Run your boiler for an hour. Take a finishing reading of your gas meter and plug your numbers in to the following formula:

`boilerRateM3PerMin` = (finishing reading - starting reading) / 60

## API

`GET /api/today | /api/week | /api/month | /api/year` (send `Authorization: Bearer <token>` if `apiToken` is set)

    {
      "period": "today", "from": "...", "to": "...",
      "heating_minutes": 60, "hot_water_minutes": 30, "elapsed_minutes": 930,
      "gas_m3": 1.8,
      "metered_charge_pence": 180,
      "standing_charge_pence": 186,
      "total_pence": 366
    }

- metered_charge = (heating minutes + hot water minutes) x boiler rate x gas price
- standing_charge = elapsed minutes since period start x (pence per day / 1440)
- Periods start at local midnight: today, Monday (week), 1st of month, 1 Jan.
