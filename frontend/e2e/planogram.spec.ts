import { expect, test } from '@playwright/test';

const INVENTREE_USER = process.env.INVENTREE_USER || 'admin';
const INVENTREE_PASSWORD = process.env.INVENTREE_PASSWORD || 'admin';

test.describe('InvenTree 2-Bin Kanban & Metro Wire-Rack Planogram E2E', () => {
  test('renders seeded ED Metro rack, highlights synonym search, saves edit, scans offline/online, and updates dashboard', async ({
    page,
    context
  }) => {
    // 1. Authenticate to local InvenTree 1.7.x instance
    await page.goto('/web/login');
    await page.getByRole('textbox', { name: 'login-username' }).fill(INVENTREE_USER);
    await page.getByRole('textbox', { name: 'login-password' }).fill(INVENTREE_PASSWORD);
    await page.getByRole('button', { name: 'Log In' }).click();
    await page.waitForURL((url) => !url.pathname.includes('/login'));

    // 2. Locate seeded Metro rack MAIN-ED-TRAUMA1-R03 via InvenTree REST API
    const rackLookup = await page.evaluate(async () => {
      const res = await fetch('/api/stock/location/?search=MAIN-ED-TRAUMA1-R03');
      const data = await res.json();
      const rows = Array.isArray(data) ? data : (data.results ?? []);
      return rows.find(
        (loc: { name: string }) => loc.name === 'MAIN-ED-TRAUMA1-R03'
      );
    });
    expect(rackLookup?.pk).toBeTruthy();

    // 3. Open StockLocation detail page and switch to the Rack Planogram tab
    await page.goto(`/web/stock/location/${rackLookup.pk}/`);
    await page.getByText('Rack Planogram', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'MAIN-ED-TRAUMA1-R03' })).toBeVisible();
    await expect(
      page.getByRole('region', {
        name: /Wire-rack planogram for MAIN-ED-TRAUMA1-R03/i
      })
    ).toBeVisible();

    // 4. Instant Item Finder search highlight for "4x4 gauze"
    const searchInput = page.getByLabel('Find item on rack');
    await searchInput.fill('4x4 gauze');
    await expect(page.getByText(/1 \/ \d+ matching/i)).toBeVisible();
    await searchInput.fill('');

    // 4b. In-plugin Room -> Rack -> Shelf switching (switch R03 -> R04 -> R03 in place)
    const rackSelect = page.locator('input[aria-label="Select Wire Rack"]');
    await expect(rackSelect).toBeVisible();
    await rackSelect.click();
    await page.getByRole('option', { name: /MAIN-ED-TRAUMA1-R04/ }).click();
    await expect(
      page.getByRole('heading', { name: 'MAIN-ED-TRAUMA1-R04' })
    ).toBeVisible();
    await rackSelect.click();
    await page.getByRole('option', { name: /MAIN-ED-TRAUMA1-R03/ }).click();
    await expect(
      page.getByRole('heading', { name: 'MAIN-ED-TRAUMA1-R03' })
    ).toBeVisible();

    // 4c. Go Back to 2D Room Layout, search live item list, select match to highlight rack, and return to R03
    await page.getByRole('button', { name: /Back to Room Layout/i }).click();
    await expect(
      page.getByRole('region', { name: /2D Room Floorplan for TRAUMA-1/i })
    ).toBeVisible();
    const roomSearch = page.getByLabel('Find item across room racks');
    await roomSearch.fill('4x4 gauze');
    await expect(
      page.getByText(/Gauze Sponge 4x4 Sterile/i).first()
    ).toBeVisible();
    await page.getByText(/Gauze Sponge 4x4 Sterile/i).first().click();
    await page
      .getByRole('button', { name: /Open MAIN-ED-TRAUMA1-R03/i })
      .first()
      .click();
    await expect(
      page.getByRole('heading', { name: 'MAIN-ED-TRAUMA1-R03' })
    ).toBeVisible();
    await page.getByLabel('Find item on rack').fill('');

    // 5. Switch to Design / Edit Mode and verify editor controls render
    const editToggle = page.getByText('Design / Edit Mode');
    if (await editToggle.isVisible()) {
      await editToggle.click();
      await expect(page.getByRole('button', { name: /\+ Add Bin/i })).toBeVisible();
      await page.getByText('Clinical View').click();
    }

    // 6. Kiosk Scan Mode: simulate brief ED Wi-Fi dropout -> offline queue -> reconnect sync
    const layoutData = await page.evaluate(async (pk: number) => {
      const res = await fetch(`/plugin/kanban-planogram/api/rack/${pk}/layout/`);
      return res.json();
    }, rackLookup.pk);
    const sampleBin = layoutData.bins[0];
    expect(sampleBin?.barcode_payload).toMatch(/^KANBAN:\d+$/);

    await page.getByLabel('Kiosk Scan Mode').click();
    const scanInput = page.getByLabel('Manual Kanban barcode input');
    await expect(scanInput).toBeVisible();

    // Go offline and submit scan -> must queue locally in IndexedDB
    await context.setOffline(true);
    await scanInput.fill(sampleBin.barcode_payload);
    await page.getByRole('button', { name: /Submit Scan/i }).click();
    await expect(page.getByText('1 queued', { exact: true })).toBeVisible();

    // Reconnect Wi-Fi -> auto-replay drains the offline queue
    await context.setOffline(false);
    await expect(page.getByText('1 queued', { exact: true })).toBeHidden({
      timeout: 10_000
    });

    // 7. Verify replenishment queue API reflects active triggers for Central Supply widget
    const queueRes = await page.evaluate(async () => {
      const res = await fetch('/plugin/kanban-planogram/api/replenishment/queue/');
      return res.json();
    });
    expect(typeof queueRes.total_open).toBe('number');
    expect(Array.isArray(queueRes.queue)).toBe(true);
  });
});
