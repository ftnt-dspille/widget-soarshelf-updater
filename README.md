# soarshelfUpdater

FortiSOAR widget that installs and updates the soarshelf widgets and connectors on a FortiSOAR box.

- Lists the soarshelf catalogue against what the box has installed.
- Installs widgets and connectors that are not on the box yet (a new connector install never replaces anything).
- One-click connector update: verified download (sha256), install with replace, configurations read before and
  after and reported. Refused when the connector is not installed, no verified package is available, or the
  package is not newer.
- Turns on the box settings it needs (custom connectors, Build Your Own Widget) with a confirm step, and reads
  them back before the action is allowed.
- Installs solution packs and playbook collections that are not on the box yet, and reinstalls one that is
  (Replace, after a confirm). A pack goes through the solution-pack installer and its import job, the way pyfsr
  `install_from_file` and `wait_for_install` do; a playbook collection is posted the way pyfsr `import_export`
  posts it. Both are sha256-verified before anything is sent to the box.

## User guide

Turn on the types to show (widget settings: Types to show) and "Also show soarshelf items that are not installed".

| Type | Install | Replace | What the widget refuses (nothing is sent to the box) |
|---|---|---|---|
| Widget | Install (needs Build Your Own Widget) | Update when a newer version is listed | no verified package, no widget name in the catalogue |
| Connector | Install (needs custom connectors) | Update, configurations kept are reported | not installed or not newer (update), no verified package |
| Solution pack | Install | Replace... then confirm | sha256 mismatch, version in the zip not the catalogue's, bundled connector or widget installers (import with the Import Wizard), a required solution pack that is missing or older (`requires pack X >= v`), a schema change in the import options (the import job is discarded) |
| Playbook collection | Install | Replace... then confirm (the old collection's playbooks are deleted first) | sha256 mismatch, a collection on the box with the same name or uuid until Replace is confirmed, a required solution pack |

After an install the row reads back from the box: a pack by name and version, a collection by name with its
playbook count. A row shows "Install" only when the item is not on the box and every check passes; the
action cell says why when it does not.

## 5-minute demo script

1. Settings (gear on the widget): add Solution packs and Playbooks to Types to show; tick "Also show soarshelf
   items that are not installed"; Save.
2. Browse: the header counts installed items and updates; each row shows its status and what it carries
   (for example "1 collection, 2 playbooks").
3. Install a playbook collection: Install, then the progress line "Installed 1 collection, 2 playbooks." Open
   Playbooks and find the collection.
4. Install a solution pack: Install, then "Installed <label> <version> (N playbooks in the pack)." The row
   reads Up to date.
5. Install a widget and update a connector: Install on the widget (after Build Your Own Widget is on); Update on
   the connector, then "Updated to 2.0.0. Configurations kept: 1."
6. Refusals: a playbook already on the box shows Replace... (not Install); Replace asks first and only then
   deletes the old collection. A pack that needs another pack shows "Requires solution pack ...". A package
   whose sha256 does not match the catalogue never reaches the box.

## Layout

- `widget/` the widget (`info.json`, view and edit templates and controllers, `widgetAssets/js/soarshelfModel.js`).
- `widget/widgetAssets/js/soarshelfWizard.js` the solution pack and playbook collection rules (zip reader, import job, collection POST).
- `tests/` jest unit tests for the model, the wizard rules and the view controller; `tests/e2e/` the widget's browser flows (mocked catalogue and box).

## Test

```
npm install
npm test
```

CI runs the same two commands (`.github/workflows/ci.yml`); the `test` check gates promotion to main.
