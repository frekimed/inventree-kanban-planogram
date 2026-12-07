import type { InvenTreePluginContext } from '@inventreedb/ui';
import { Alert, Stack, Text } from '@mantine/core';

function PluginSettingsDisplay({
  context: _context
}: {
  context: InvenTreePluginContext;
}) {
  return (
    <Alert color='blue' title='Kanban Planogram Configuration'>
      <Stack gap='xs'>
        <Text size='sm'>
          Configure display units, snap grid precision, duplicate-scan cooldown,
          and Central Supply transfer behavior using the plugin settings below.
        </Text>
        <Text size='xs' c='dimmed'>
          Zero-PHI guardrail active: this plugin tracks only supply SKUs,
          physical rack/bin geometry, lot/expiration metadata, and unit-level
          replenishment events.
        </Text>
      </Stack>
    </Alert>
  );
}

export function RenderPluginSettings(context: InvenTreePluginContext) {
  return <PluginSettingsDisplay context={context} />;
}
