# soarshelfUpdater

FortiSOAR widget that installs and updates the soarshelf widgets and connectors on a FortiSOAR box.

- Lists the soarshelf catalogue against what the box has installed.
- Installs widgets and connectors that are not on the box yet (a new connector install never replaces anything).
- One-click connector update: verified download (sha256), install with replace, configurations read before and
  after and reported. Refused when the connector is not installed, no verified package is available, or the
  package is not newer.
- Turns on the box settings it needs (custom connectors, Build Your Own Widget) with a confirm step, and reads
  them back before the action is allowed.

## Layout

- `widget/` the widget (`info.json`, view and edit templates and controllers, `widgetAssets/js/soarshelfModel.js`).
- `tests/` jest unit tests for the model and the view controller.

## Test

```
npm install
npm test
```

CI runs the same two commands (`.github/workflows/ci.yml`); the `test` check gates promotion to main.
