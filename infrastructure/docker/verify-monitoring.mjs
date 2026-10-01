import assert from 'node:assert/strict';

const prometheusUrl = process.env.PROMETHEUS_URL ?? 'http://localhost:9090';
const grafanaUrl = process.env.GRAFANA_URL ?? 'http://localhost:3002';
const grafanaPassword = process.env.GRAFANA_ADMIN_PASSWORD;
assert(grafanaPassword, 'GRAFANA_ADMIN_PASSWORD is required for provisioning verification.');
const authorization = `Basic ${Buffer.from(`${process.env.GRAFANA_ADMIN_USER ?? 'admin'}:${grafanaPassword}`).toString('base64')}`;

async function readJson(url, authenticated = false) {
  const response = await fetch(url, {
    headers: authenticated ? { Authorization: authorization } : {},
    signal: globalThis.AbortSignal.timeout(5000),
  });
  assert(response.ok, `Monitoring request returned HTTP ${response.status}.`);
  return response.json();
}

async function check() {
  // Give the first scrape time to finish after Compose reports API health.
  let targets = [];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    targets = (await readJson(`${prometheusUrl}/api/v1/targets`)).data.activeTargets;
    if (
      ['growboss-api', 'prometheus'].every((job) =>
        targets.some((target) => target.labels.job === job && target.health === 'up'),
      )
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  for (const job of ['growboss-api', 'prometheus']) {
    assert(
      targets.some((target) => target.labels.job === job && target.health === 'up'),
      `Prometheus target ${job} is not healthy.`,
    );
  }
  const datasource = await readJson(`${grafanaUrl}/api/datasources/uid/growboss-prometheus`, true);
  assert.equal(datasource.type, 'prometheus');
  assert.equal(datasource.url, 'http://growboss-prometheus:9090');
  const { dashboard } = await readJson(
    `${grafanaUrl}/api/dashboards/uid/growboss-operations`,
    true,
  );
  assert(dashboard.panels.length >= 7, 'Growboss dashboard is missing required panels.');
  for (const panel of dashboard.panels) {
    const query = panel.targets[0].expr;
    const result = await readJson(
      `${prometheusUrl}/api/v1/query?query=${encodeURIComponent(query)}`,
    );
    assert.equal(result.status, 'success', `Invalid Prometheus query for ${panel.title}.`);
  }
  process.stdout.write(
    `Monitoring verified: both scrape targets up, Prometheus datasource and ${dashboard.panels.length} dashboard queries provisioned.\n`,
  );
}

await check();
